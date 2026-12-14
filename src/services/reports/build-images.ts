import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createLogger } from "@/lib/observability/logger";
import type { ReportImages } from "@/lib/reports/pdf/types";
import type { BladeSection, DamageEntry, Face, RawFinding, RawMosaic, ReportModel } from "@/lib/reports/types";
import { MEDIA_BUCKET } from "@/services/inspections/deletion";
import type { Database } from "@/services/supabase/database.types";
import { damageCrop, fullImage, limit, stripWithMarkers, type ImageSource } from "./images";
import { withTimeout } from "./timeout";

const log = createLogger("api.request");
const OPEN = { limitInputPixels: false, sequentialRead: true } as const;
const RED = "#E10600";
/** Descargas y procesamiento de imágenes en paralelo como máximo. */
const CONCURRENCY = 6;
/** Media franja de reconstrucción alrededor de un daño, en metros de radio (spec §7.4). */
const BAND_M = 2;

const LOGO = path.join(process.cwd(), "public", "images", "email", "nexus-logo.png");
const COVER = path.join(process.cwd(), "public", "images", "reports", "portada.jpg");

type Region = NonNullable<RawFinding["region"]>;
type Marker = { number: number; radiusM: number | null; face: Face | null };

/** Plazo por descarga de una imagen de Storage. */
export const MEDIA_TIMEOUT_MS = 15_000;

/**
 * Lee del bucket privado `inspection-media` (fotos, vistas previas, mosaicos y teselas DZI viven todos ahí)
 * con el cliente de SERVICIO. Cualquier error (404, red) o una descarga que pase de `timeoutMs` → null: el
 * reporte muestra «Imagen no disponible». La señal corta la petición HTTP; la carrera garantiza el plazo.
 */
export function mediaSource(db: SupabaseClient<Database>, opts: { timeoutMs?: number } = {}): ImageSource {
  const ms = opts.timeoutMs ?? MEDIA_TIMEOUT_MS;
  return (p) => {
    const fetchOne = async (): Promise<Buffer | null> => {
      try {
        const { data, error } = await db.storage.from(MEDIA_BUCKET).download(p, {}, { signal: AbortSignal.timeout(ms) });
        if (error || !data) return null;
        return Buffer.from(await data.arrayBuffer());
      } catch {
        return null;
      }
    };
    return withTimeout(fetchOne(), ms, () => {
      log.warn("reports.image_failed", { fn: "mediaSource", path: p, error: `timeout ${ms} ms` });
      return null;
    });
  };
}

/**
 * Marcadores de una tira: en PS/SS, los daños de su cara más los de LE y TE (los bordes se ven de ambos
 * lados); en una tira sustituta LE/TE, solo los de esa cara. Los daños sin cara no se marcan.
 */
export function stripMarkers(section: Pick<BladeSection, "damages">, face: Face): Marker[] {
  const shows = (f: Face | null) =>
    f !== null && (f === face || ((face === "PS" || face === "SS") && (f === "LE" || f === "TE")));
  return section.damages
    .filter((d) => shows(d.face))
    .map((d) => ({ number: d.number, radiusM: d.radiusM, face: d.face }));
}

/**
 * «Imagen completa» de un daño sobre reconstrucción: franja del mosaico de ±2 m de radio alrededor del
 * daño (todo el ancho de la pala), con su contorno en rojo; lado mayor <= 1600, JPEG 80. Escala: `mm_per_px`,
 * si no la calibración raíz-punta con la longitud de pala, si no el 5 % del largo. Solo mosaicos `image`
 * (un DZI → null). Nunca lanza.
 */
export async function mosaicBand(
  src: ImageSource,
  mosaic: RawMosaic,
  region: Region | null,
  bladeLengthM: number | null,
): Promise<Buffer | null> {
  try {
    if (mosaic.format !== "image" || !region || region.points.length === 0) return null;
    const buf = await src(mosaic.path);
    if (!buf) return null;
    const meta = await sharp(buf, OPEN).metadata();
    const W = meta.width, H = meta.height;
    if (!W || !H) return null;

    const vertical = H > W;
    const long = vertical ? H : W;
    // Las medidas del mosaico van en px de su resolución completa; la imagen leída puede ser otra.
    const k = long / ((vertical ? mosaic.heightPx : mosaic.widthPx) || long);
    let pxPerM: number | null = null;
    if (mosaic.mmPerPx != null && mosaic.mmPerPx > 0) pxPerM = (1000 / mosaic.mmPerPx) * k;
    else if (mosaic.rootRowPx != null && mosaic.tipRowPx != null && bladeLengthM != null && bladeLengthM > 0) {
      pxPerM = (Math.abs(mosaic.tipRowPx - mosaic.rootRowPx) / bladeLengthM) * k;
    }
    const half = pxPerM && pxPerM > 0 ? BAND_M * pxPerM : long * 0.05;

    const along = region.points.map(([x, y]) => (vertical ? y : x) * long);
    const start = Math.max(0, Math.floor(Math.min(...along) - half));
    const end = Math.min(long, Math.ceil(Math.max(...along) + half));
    if (end - start < 1) return null;
    const box = vertical
      ? { left: 0, top: start, width: W, height: end - start }
      : { left: start, top: 0, width: end - start, height: H };

    const cut = await sharp(buf, OPEN).extract(box).toBuffer();
    const s = Math.min(1, 1600 / Math.max(box.width, box.height));
    const ow = Math.max(1, Math.round(box.width * s)), oh = Math.max(1, Math.round(box.height * s));
    const base = s < 1 ? await sharp(cut).resize(ow, oh).toBuffer() : cut;

    const map = ([x, y]: [number, number]) => [(x * W - box.left) * s, (y * H - box.top) * s] as const;
    const pts = region.points.map(map);
    let shape: string;
    if (region.type === "box" && pts.length >= 2) {
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const x0 = Math.min(...xs), y0 = Math.min(...ys);
      shape = `<rect x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${(Math.max(...xs) - x0).toFixed(1)}" height="${(Math.max(...ys) - y0).toFixed(1)}" fill="none" stroke="${RED}" stroke-width="4"/>`;
    } else {
      shape = `<polygon points="${pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")}" fill="none" stroke="${RED}" stroke-width="4" stroke-linejoin="round"/>`;
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ow}" height="${oh}">${shape}</svg>`;
    return await sharp(base).composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 80 }).toBuffer();
  } catch (e) {
    log.warn("reports.image_failed", { fn: "mosaicBand", path: mosaic.path, error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

/** Fuente que descarga cada ruta una sola vez (la promesa se comparte entre quienes la piden). */
function memoSource(src: ImageSource): ImageSource {
  const cache = new Map<string, Promise<Buffer | null>>();
  return (p) => {
    let hit = cache.get(p);
    if (!hit) {
      hit = Promise.resolve()
        .then(() => src(p))
        .catch(() => null);
      cache.set(p, hit);
    }
    return hit;
  };
}

async function readOptional(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch {
    return null;
  }
}

/**
 * Imágenes ya procesadas del PDF. Por daño en foto: la vista previa (o el original si no hay) completa y el
 * recorte de la región (sin región, sin recorte). Por daño en reconstrucción: la franja de ±2 m y el recorte
 * sobre el mosaico (`mosaics` = los del reporte; si el mosaico no está o es DZI, sin imágenes). Tiras de
 * cada pala con sus marcadores. Todo lo que falle queda en null y el reporte se genera igual; el logo sí es
 * obligatorio. Hasta 6 descargas/procesos a la vez.
 */
export async function buildReportImages(
  model: ReportModel,
  src: ImageSource,
  mosaics: RawMosaic[] = [],
): Promise<ReportImages> {
  const run = limit(CONCURRENCY);
  // Los mosaicos se comparten entre la tira y los daños marcados en ella: se descargan una vez.
  const mosaicSrc = memoSource(src);
  const mosaicById = new Map<string, RawMosaic>(mosaics.map((m) => [m.id, m]));
  for (const b of model.blades) for (const st of b.strips) mosaicById.set(st.mosaic.id, st.mosaic);

  const damageImages = async (d: DamageEntry): Promise<{ full: Buffer | null; crop: Buffer | null }> => {
    const f = d.finding;
    if (f.capture) {
      const p = f.capture.previewPath ?? f.capture.originalPath;
      const one = memoSource(src);
      const [full, crop] = await Promise.all([
        fullImage(one, p),
        f.region ? damageCrop(one, p, f.region, f.capture.widthPx, f.capture.heightPx) : Promise.resolve(null),
      ]);
      return { full, crop };
    }
    const m = f.mosaicId ? mosaicById.get(f.mosaicId) : undefined;
    if (!m || m.format !== "image" || !f.region) return { full: null, crop: null };
    const [full, crop] = await Promise.all([
      mosaicBand(mosaicSrc, m, f.region, model.bladeLengthM),
      damageCrop(mosaicSrc, m.path, f.region, m.widthPx ?? 0, m.heightPx ?? 0),
    ]);
    return { full, crop };
  };

  const entries = model.blades.flatMap((b) => b.damages);
  const strips = model.blades.flatMap((b) =>
    b.strips.map((st) => ({ id: st.mosaic.id, mosaic: st.mosaic, markers: stripMarkers(b, st.face) })),
  );

  const [logo, cover, damageList, stripList] = await Promise.all([
    readFile(LOGO),
    readOptional(COVER),
    Promise.all(entries.map((d) => run(() => damageImages(d)).then((img) => [d.findingId, img] as const))),
    Promise.all(
      strips.map((st) =>
        run(() => stripWithMarkers(mosaicSrc, st.mosaic, st.markers, model.bladeLengthM)).then((img) => [st.id, img] as const),
      ),
    ),
  ]);

  return {
    logo,
    cover,
    damages: Object.fromEntries(damageList),
    strips: Object.fromEntries(stripList),
  };
}
