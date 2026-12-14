import sharp, { type OverlayOptions } from "sharp";
import { createLogger } from "@/lib/observability/logger";
import type { Face, RawMosaic } from "@/lib/reports/types";

const log = createLogger("api.request");
const OPEN = { limitInputPixels: false, sequentialRead: true } as const;

// Hilos de libvips por operación, una vez por proceso: las imágenes ya van en paralelo (y puede haber más de una
// generación), así que más hilos solo suben el pico de CPU y memoria. Es la misma copia de sharp de next/image.
sharp.concurrency(2);

/*
 * Parámetros de las imágenes del PDF (tamaño y calidad JPEG). Tras el primer despliegue a producción, cambiarlos
 * exige subir REPORT_TEMPLATE_VERSION (src/lib/reports/version.ts): si no, los reportes guardados no se regeneran.
 */
/** «Imagen completa» (foto o franja del mosaico): lado mayor y calidad. */
export const FULL_MAX_PX = 1280;
export const FULL_QUALITY = 75;
/** Recorte del daño: lado mayor y calidad (4:4:4 para que el contorno rojo no se corra). */
export const CROP_MAX_PX = 1000;
export const CROP_QUALITY = 85;

function warn(fn: string, path: string | null, err: unknown) {
  log.warn("reports.image_failed", { fn, path, error: err instanceof Error ? err.message : String(err) });
}

/**
 * null = no disponible. `kind` permite a la fuente dar más plazo a los mosaicos (archivos grandes) que a las
 * fotos; `signal` (plazo de la generación vencido) le permite cortar la descarga. Las funciones de este módulo no
 * los usan.
 */
export type ImageSource = (path: string, kind?: "photo" | "mosaic", signal?: AbortSignal) => Promise<Buffer | null>;

const RED = "#E10600";

async function read(src: ImageSource, path: string | null): Promise<Buffer | null> {
  if (!path) return null;
  try {
    return await src(path);
  } catch {
    return null;
  }
}

/** Utilidad de concurrencia tipo p-limit. */
export function limit(concurrency: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    active--;
    queue.shift()?.();
  };
  return <T>(fn: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      const run = () => {
        active++;
        Promise.resolve().then(fn).then(resolve, reject).finally(next);
      };
      if (active < concurrency) run();
      else queue.push(run);
    });
}

/** JPEG completo, lado mayor <= FULL_MAX_PX, calidad FULL_QUALITY. */
export async function fullImage(src: ImageSource, path: string | null): Promise<Buffer | null> {
  try {
    const buf = await read(src, path);
    if (!buf) return null;
    return await sharp(buf, OPEN)
      .resize(FULL_MAX_PX, FULL_MAX_PX, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: FULL_QUALITY })
      .toBuffer();
  } catch (e) {
    warn("fullImage", path, e);
    return null;
  }
}

/**
 * Recorte alrededor del daño con contorno rojo, lado mayor <= CROP_MAX_PX. `region` va normalizada 0..1 sobre la
 * foto; se escala con el tamaño de la imagen realmente leída (imgW/imgH solo si faltan sus metadatos).
 */
export async function damageCrop(
  src: ImageSource,
  path: string | null,
  region: { type: "box" | "polygon"; points: [number, number][] } | null,
  imgW: number,
  imgH: number,
): Promise<Buffer | null> {
  try {
    if (!region || region.points.length === 0) return null;
    const buf = await read(src, path);
    if (!buf) return null;
    const meta = await sharp(buf, OPEN).metadata();
    const W = meta.width ?? imgW;
    const H = meta.height ?? imgH;
    if (!W || !H) return null;

    const pts = region.points.map(([x, y]) => [x * W, y * H] as [number, number]);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const w = Math.round(Math.min(W, Math.max(600, (x1 - x0) * 3)));
    const h = Math.round(Math.min(H, Math.max(600, (y1 - y0) * 3)));
    const left = Math.min(Math.max(Math.round((x0 + x1) / 2 - w / 2), 0), W - w);
    const top = Math.min(Math.max(Math.round((y0 + y1) / 2 - h / 2), 0), H - h);

    const cropped = await sharp(buf, OPEN).extract({ left, top, width: w, height: h }).toBuffer();
    const k = Math.min(1, CROP_MAX_PX / Math.max(w, h));
    const base = k < 1 ? await sharp(cropped).resize(Math.round(w * k), Math.round(h * k)).toBuffer() : cropped;
    const ow = Math.round(w * k), oh = Math.round(h * k);

    const map = (p: [number, number]): [number, number] => [(p[0] - left) * k, (p[1] - top) * k];
    let shape: string;
    if (region.type === "box" && pts.length >= 2) {
      const [ax, ay] = map([x0, y0]);
      const [bx, by] = map([x1, y1]);
      shape = `<rect x="${ax.toFixed(1)}" y="${ay.toFixed(1)}" width="${(bx - ax).toFixed(1)}" height="${(by - ay).toFixed(1)}" fill="none" stroke="${RED}" stroke-width="4"/>`;
    } else {
      shape = `<polygon points="${pts.map((p) => map(p).map((v) => v.toFixed(1)).join(",")).join(" ")}" fill="none" stroke="${RED}" stroke-width="4" stroke-linejoin="round"/>`;
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ow}" height="${oh}">${shape}</svg>`;
    return await sharp(base)
      .composite([{ input: Buffer.from(svg) }])
      .jpeg({ quality: CROP_QUALITY, chromaSubsampling: "4:4:4" })
      .toBuffer();
  } catch (e) {
    warn("damageCrop", path, e);
    return null;
  }
}

type Marker = { number: number; radiusM: number | null; face: Face | null };

/** Tira horizontal (raíz a la izquierda, 1800 px de largo) con marcadores numerados por radio. */
export async function stripWithMarkers(
  src: ImageSource,
  mosaic: RawMosaic,
  markers: Marker[],
  bladeLengthM: number | null,
): Promise<Buffer | null> {
  try {
    let raw: Buffer | null;
    let fullW: number | null = null;
    let fullH: number | null = null;
    if (mosaic.format === "dzi") {
      const d = await dziCompose(src, mosaic.path, 1800);
      raw = d?.buffer ?? null;
      fullW = d?.width ?? null;
      fullH = d?.height ?? null;
    } else {
      raw = await read(src, mosaic.path);
    }
    if (!raw) return null;
    const m0 = await sharp(raw, OPEN).metadata();
    if (!m0.width || !m0.height) return null;
    const vertical = m0.height > m0.width;
    const rootAtTop = mosaic.rootAtTop !== false;

    // Reducir ANTES de girar: girar a resolución completa decodifica la tira entera en memoria (~3 bytes/px, cientos
    // de MB en una tira de 80 m); reducida primero, el JPEG se decodifica a escala. Lado mayor 1800 = ancho final.
    const small = await sharp(raw, OPEN)
      .resize(1800, 1800, { fit: "inside", withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    let pipeline = sharp(small.data, {
      raw: { width: small.info.width, height: small.info.height, channels: small.info.channels },
    });
    if (vertical) pipeline = pipeline.rotate(rootAtTop ? 270 : 90);
    const oriented = await pipeline.png().toBuffer({ resolveWithObject: true });
    const W = oriented.info.width, H = oriented.info.height;

    // Largo del eje de la tira en las unidades de fila del mosaico.
    const longMosaic = vertical
      ? (mosaic.heightPx ?? fullH ?? m0.height)
      : (mosaic.widthPx ?? fullW ?? m0.width);
    const calibrated = mosaic.rootRowPx != null && mosaic.tipRowPx != null;

    const circles: string[] = [];
    for (const mk of markers) {
      if (mk.radiusM == null || bladeLengthM == null || bladeLengthM <= 0) continue;
      let frac: number;
      if (calibrated) {
        const row = mosaic.rootRowPx! + (mk.radiusM / bladeLengthM) * (mosaic.tipRowPx! - mosaic.rootRowPx!);
        frac = vertical && !rootAtTop ? 1 - row / longMosaic : row / longMosaic;
      } else {
        frac = mk.radiusM / bladeLengthM;
      }
      frac = Math.min(1, Math.max(0, frac));
      const cx = Math.min(W - 14, Math.max(14, frac * W));
      const yFrac = mk.face === "LE" ? 0.15 : mk.face === "TE" ? 0.85 : 0.5;
      const cy = Math.min(H - 14, Math.max(14, yFrac * H));
      circles.push(
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="14" fill="${RED}" stroke="#fff" stroke-width="1.5"/>` +
          `<text x="${cx.toFixed(1)}" y="${(cy + 5).toFixed(1)}" font-family="sans-serif" font-size="15" font-weight="bold" fill="#fff" text-anchor="middle">${mk.number}</text>`,
      );
    }
    let out = sharp(oriented.data);
    if (circles.length) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${circles.join("")}</svg>`;
      out = out.composite([{ input: Buffer.from(svg) }]);
    }
    return await out.jpeg({ quality: 85, chromaSubsampling: "4:4:4" }).toBuffer();
  } catch (e) {
    warn("stripWithMarkers", mosaic.path, e);
    return null;
  }
}

/** Reconstruye desde un .dzi el nivel más pequeño cuyo lado mayor sea >= targetPx. */
export async function dziSource(src: ImageSource, dziPath: string, targetPx: number): Promise<Buffer | null> {
  return (await dziCompose(src, dziPath, targetPx))?.buffer ?? null;
}

/** Como dziSource, con el tamaño a resolución completa (del XML) para calcular posiciones. */
async function dziCompose(
  src: ImageSource,
  dziPath: string,
  targetPx: number,
): Promise<{ buffer: Buffer; width: number; height: number } | null> {
  try {
    const xmlBuf = await read(src, dziPath);
    if (!xmlBuf) return null;
    const xml = xmlBuf.toString("utf8");
    const attr = (re: RegExp) => {
      const m = re.exec(xml);
      return m ? m[1] : null;
    };
    const width = Number(attr(/Width="(\d+)"/));
    const height = Number(attr(/Height="(\d+)"/));
    const tile = Number(attr(/TileSize="(\d+)"/));
    const overlap = Number(attr(/Overlap="(\d+)"/) ?? 0);
    const format = attr(/Format="(\w+)"/) ?? "jpg";
    if (!width || !height || !tile) return null;

    const maxLevel = Math.ceil(Math.log2(Math.max(width, height)));
    let level = maxLevel;
    for (let l = 0; l <= maxLevel; l++) {
      const s = 2 ** (l - maxLevel);
      if (Math.ceil(Math.max(width, height) * s) >= targetPx) {
        level = l;
        break;
      }
    }
    const s = 2 ** (level - maxLevel);
    const lw = Math.ceil(width * s), lh = Math.ceil(height * s);
    const base = dziPath.replace(/\.dzi$/i, "");
    const cols = Math.ceil(lw / tile), rows = Math.ceil(lh / tile);

    const parts: OverlayOptions[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const buf = await read(src, `${base}_files/${level}/${c}_${r}.${format}`);
        if (!buf) return null;
        const dl = c > 0 ? overlap : 0, dt = r > 0 ? overlap : 0;
        const meta = await sharp(buf).metadata();
        const tw = (meta.width ?? 0) - dl, th = (meta.height ?? 0) - dt;
        if (tw <= 0 || th <= 0) return null;
        const piece = await sharp(buf).extract({ left: dl, top: dt, width: tw, height: th }).toBuffer();
        parts.push({ input: piece, left: c * tile, top: r * tile });
      }
    }
    const buffer = await sharp({ create: { width: lw, height: lh, channels: 3, background: "#000" } })
      .composite(parts)
      .jpeg({ quality: 90 })
      .toBuffer();
    return { buffer, width, height };
  } catch (e) {
    warn("dziSource", dziPath, e);
    return null;
  }
}
