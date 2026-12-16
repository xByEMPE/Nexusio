import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createLogger } from "@/lib/observability/logger";
import type { ReportImages } from "@/lib/reports/pdf/types";
import type { DamageEntry, RawFinding, RawMosaic, ReportModel } from "@/lib/reports/types";
import { MEDIA_BUCKET } from "@/services/inspections/deletion";
import type { Database } from "@/services/supabase/database.types";
import {
  damageCrop, FULL_MAX_PX, FULL_QUALITY, fullImage, limit, stripImage, XLSX_CROP_MAX_ASPECT, XLSX_CROP_MAX_PX,
  XLSX_CROP_QUALITY, type ImageSource,
} from "./images";
import { withTimeout } from "./timeout";

const log = createLogger("api.request");
const OPEN = { limitInputPixels: false, sequentialRead: true } as const;
const RED = "#E10600";
/** Descargas y procesamiento de imágenes en paralelo como máximo (acota el pico de memoria de una generación). */
const CONCURRENCY = 3;
/** Media franja de reconstrucción alrededor de un daño, en metros de radio (spec §7.4). */
const BAND_M = 2;

const LOGO = path.join(process.cwd(), "public", "images", "email", "nexus-logo.png");
const COVER = path.join(process.cwd(), "public", "images", "reports", "portada.jpg");

type Region = NonNullable<RawFinding["region"]>;

/** Plazo por descarga de una foto (o vista previa) de Storage. */
export const MEDIA_TIMEOUT_MS = 15_000;
/** Plazo por descarga de un mosaico (archivo grande); menor que el plazo de generación de 90 s. */
export const MOSAIC_TIMEOUT_MS = 45_000;

/** Lo que entrega buildReportImages: las imágenes del PDF y cuántas fallaron. */
export type BuiltImages = ReportImages & {
  /**
   * Imágenes que debían salir y no salieron (descarga o proceso fallidos). No cuenta lo que no tiene fuente: sin
   * región no hay recorte; un daño sobre un mosaico DZI o que no está en el reporte no lleva imágenes.
   */
  missing: number;
};

export type BuildImagesOptions = {
  /** Se aborta al vencer el plazo de la generación: corta las descargas pendientes y evita las que faltan. */
  signal?: AbortSignal;
  /** Aviso al soltar el buffer de un mosaico (terminó su último consumidor); para medir memoria en pruebas. */
  onMosaicRelease?: (path: string) => void;
};

/**
 * Lee del bucket privado `inspection-media` (fotos, vistas previas, mosaicos y teselas DZI viven todos ahí)
 * con el cliente de SERVICIO. Cualquier error (404, red) o una descarga que pase del plazo → null: el reporte
 * muestra «Imagen no disponible». Plazo: `mosaicTimeoutMs` para `kind = "mosaic"`, si no `timeoutMs`. La señal
 * corta la petición HTTP (al vencer el plazo o al abortarse `stop`, el plazo de la generación); la carrera
 * garantiza el plazo. Con `stop` ya abortada no descarga.
 */
export function mediaSource(
  db: SupabaseClient<Database>,
  opts: { timeoutMs?: number; mosaicTimeoutMs?: number } = {},
): ImageSource {
  return (p, kind, stop) => {
    if (stop?.aborted) return Promise.resolve(null);
    const ms = kind === "mosaic" ? (opts.mosaicTimeoutMs ?? MOSAIC_TIMEOUT_MS) : (opts.timeoutMs ?? MEDIA_TIMEOUT_MS);
    const signal = stop ? AbortSignal.any([AbortSignal.timeout(ms), stop]) : AbortSignal.timeout(ms);
    const fetchOne = async (): Promise<Buffer | null> => {
      try {
        const { data, error } = await db.storage.from(MEDIA_BUCKET).download(p, {}, { signal });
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
 * «Imagen completa» de un daño sobre reconstrucción: franja del mosaico de ±2 m de radio alrededor del
 * daño (todo el ancho de la pala), con su contorno en rojo; lado mayor y calidad como la imagen completa de una
 * foto (FULL_MAX_PX, FULL_QUALITY). Escala: `mm_per_px`,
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
    const s = Math.min(1, FULL_MAX_PX / Math.max(box.width, box.height));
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
    return await sharp(base).composite([{ input: Buffer.from(svg) }]).jpeg({ quality: FULL_QUALITY }).toBuffer();
  } catch (e) {
    log.warn("reports.image_failed", { fn: "mosaicBand", path: mosaic.path, error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

/**
 * Fuente compartida de los mosaicos: cada ruta se descarga una sola vez mientras tenga consumidores pendientes (la
 * tira y los daños sobre ese mosaico) y el buffer se suelta al terminar el último, en vez de guardarlo hasta el
 * final de la generación. `claim` anota un consumidor antes de empezar; `use` lo ejecuta y lo da por terminado
 * (también si falla). Una ruta sin consumidor anotado (teselas DZI) no se guarda. `onRelease` avisa al soltar una
 * ruta.
 */
export function sharedSource(src: ImageSource, onRelease?: (path: string) => void) {
  const cache = new Map<string, Promise<Buffer | null>>();
  const users = new Map<string, number>();
  return {
    claim(path: string) {
      users.set(path, (users.get(path) ?? 0) + 1);
    },
    async use<T>(path: string, fn: () => Promise<T>): Promise<T> {
      try {
        return await fn();
      } finally {
        const left = (users.get(path) ?? 1) - 1;
        if (left > 0) users.set(path, left);
        else {
          users.delete(path);
          cache.delete(path);
          onRelease?.(path);
        }
      }
    },
    src: ((p: string) => {
      let hit = cache.get(p);
      if (!hit) {
        hit = Promise.resolve()
          .then(() => src(p))
          .catch(() => null);
        if (users.has(p)) cache.set(p, hit);
      }
      return hit;
    }) as ImageSource,
  };
}

/**
 * Fuente que deja de trabajar al abortarse `signal` (plazo de la generación vencido): lo que está bajando da null en
 * el acto y lo que aún no empezó ni se pide. La señal pasa a la fuente para que corte la petición HTTP.
 */
function untilAborted(src: ImageSource, signal: AbortSignal | undefined): ImageSource {
  if (!signal) return src;
  return (p, kind) => {
    if (signal.aborted) return Promise.resolve(null);
    return new Promise<Buffer | null>((resolve, reject) => {
      const stop = () => resolve(null);
      signal.addEventListener("abort", stop, { once: true });
      Promise.resolve()
        .then(() => src(p, kind, signal))
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", stop));
    });
  };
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
 * cada pala con sus marcadores. Todo lo que falle queda en null, se cuenta en `missing` y el reporte se genera
 * igual; el logo sí es obligatorio. Hasta 3 descargas/procesos a la vez, mosaico por mosaico (a lo sumo 3 en
 * memoria). Con `signal` abortada (plazo de la generación vencido) ya no se descarga nada: lo pendiente sale en
 * null y el resultado se descarta.
 */
export async function buildReportImages(
  model: ReportModel,
  src: ImageSource,
  mosaics: RawMosaic[] = [],
  opts: BuildImagesOptions = {},
): Promise<BuiltImages> {
  const run = limit(CONCURRENCY);
  const source = untilAborted(src, opts.signal);
  const mosaicById = new Map<string, RawMosaic>(mosaics.map((m) => [m.id, m]));
  for (const b of model.blades) for (const st of b.strips) mosaicById.set(st.mosaic.id, st.mosaic);
  // Solo un mosaico imagen (un archivo grande) lleva el plazo largo; el XML y cada tesela de un DZI son archivos
  // pequeños, con el de las fotos.
  const imageMosaics = new Set([...mosaicById.values()].filter((m) => m.format === "image").map((m) => m.path));
  // Los mosaicos se comparten entre la tira y los daños marcados en ella: se descargan una vez y se sueltan al
  // terminar su último consumidor.
  const shared = sharedSource((p) => source(p, imageMosaics.has(p) ? "mosaic" : "photo"), opts.onMosaicRelease);
  let missing = 0;
  /** Una imagen que debía salir y es null cuenta como fallida. */
  const wanted = (img: Buffer | null) => {
    if (!img) missing++;
    return img;
  };

  /** Mosaico con el que se dibujan las imágenes de un daño en reconstrucción (null: sin fuente, sin imágenes). */
  const bandMosaic = (d: DamageEntry): RawMosaic | null => {
    const f = d.finding;
    if (f.capture) return null;
    const m = f.mosaicId ? mosaicById.get(f.mosaicId) : undefined;
    return m && m.format === "image" && f.region ? m : null;
  };

  const damageImages = async (d: DamageEntry): Promise<{ full: Buffer | null; crop: Buffer | null }> => {
    const f = d.finding;
    if (f.capture) {
      const p = f.capture.previewPath ?? f.capture.originalPath;
      const one = memoSource((path) => source(path, "photo"));
      const [full, crop] = await Promise.all([
        fullImage(one, p),
        f.region ? damageCrop(one, p, f.region, f.capture.widthPx, f.capture.heightPx) : Promise.resolve(null),
      ]);
      return { full: wanted(full), crop: f.region ? wanted(crop) : null };
    }
    const m = bandMosaic(d);
    if (!m || !f.region) return { full: null, crop: null };
    const region = f.region;
    const [full, crop] = await shared.use(m.path, () =>
      Promise.all([
        mosaicBand(shared.src, m, region, model.bladeLengthM),
        damageCrop(shared.src, m.path, region, m.widthPx ?? 0, m.heightPx ?? 0),
      ]),
    );
    return { full: wanted(full), crop: wanted(crop) };
  };

  const entries = model.blades.flatMap((b) => b.damages);
  const strips = model.blades.flatMap((b) =>
    b.strips.map((st) => ({ id: st.mosaic.id, mosaic: st.mosaic })),
  );

  // Orden de trabajo: primero los daños en foto; luego mosaico por mosaico, sus daños y al final su tira. Con la cola
  // en orden de llegada de 3, un mosaico solo sigue en memoria mientras corre alguna de sus tareas: a lo sumo 3 a la
  // vez (antes, todos los daños iban antes que todas las tiras y cada mosaico esperaba a su tira hasta el final).
  // Los consumidores de cada mosaico se anotan antes de empezar: así el buffer vive hasta que termina el último.
  type Task = () => Promise<void>;
  const damageOut = new Map<string, { full: Buffer | null; crop: Buffer | null }>();
  const stripOut = new Map<string, Buffer | null>();
  const photoTasks: Task[] = [];
  const byMosaic = new Map<string, Task[]>();
  const mosaicTasks = (path: string): Task[] => {
    shared.claim(path);
    let list = byMosaic.get(path);
    if (!list) byMosaic.set(path, (list = []));
    return list;
  };
  for (const d of entries) {
    const task: Task = async () => {
      damageOut.set(d.findingId, await damageImages(d));
    };
    const m = bandMosaic(d);
    (m ? mosaicTasks(m.path) : photoTasks).push(task);
  }
  for (const st of strips) {
    mosaicTasks(st.mosaic.path).push(async () => {
      const img = await shared.use(st.mosaic.path, () =>
        stripImage(shared.src, st.mosaic),
      );
      stripOut.set(st.id, wanted(img));
    });
  }
  const tasks = [...photoTasks, ...[...byMosaic.values()].flat()];

  const [logo, cover] = await Promise.all([
    readFile(LOGO),
    readOptional(COVER),
    Promise.all(tasks.map((t) => run(t))),
  ]);

  return {
    logo,
    cover,
    damages: Object.fromEntries(
      entries.map((d) => [d.findingId, damageOut.get(d.findingId) ?? { full: null, crop: null }]),
    ),
    strips: Object.fromEntries(strips.map((st) => [st.id, stripOut.get(st.id) ?? null])),
    missing,
  };
}

/** Recorte de un daño para el Excel, con el tamaño real del JPEG (para colocarlo sin deformarlo). */
export type ReportCrop = { data: Buffer; width: number; height: number };

export type BuiltCrops = {
  /** Por id de daño; null = sin recorte (falló o no tiene fuente; los que fallaron están en `failed`). */
  crops: Record<string, ReportCrop | null>;
  /** Daños cuyo recorte debía salir y no salió (descarga o proceso fallidos). */
  failed: string[];
  /** `failed.length`: mismo sentido que en `BuiltImages`. */
  missing: number;
};

/**
 * Solo los recortes de los daños (lo único que lleva el Excel), a XLSX_CROP_MAX_PX: ni imagen completa, ni tiras,
 * ni logo. Mismas fuentes que `buildReportImages`: la vista previa de la foto (o el original) y, en reconstrucción,
 * el mosaico imagen del reporte (sin región, mosaico DZI o ausente → sin recorte y sin descarga). Hasta 3 a la vez;
 * cada mosaico se descarga una vez y se suelta al terminar su último daño. Con `signal` abortada no descarga nada.
 */
export async function buildReportCrops(
  model: ReportModel,
  src: ImageSource,
  mosaics: RawMosaic[] = [],
  opts: BuildImagesOptions = {},
): Promise<BuiltCrops> {
  const run = limit(CONCURRENCY);
  const source = untilAborted(src, opts.signal);
  const mosaicById = new Map<string, RawMosaic>(mosaics.map((m) => [m.id, m]));
  for (const b of model.blades) for (const st of b.strips) mosaicById.set(st.mosaic.id, st.mosaic);
  const shared = sharedSource((p) => source(p, "mosaic"), opts.onMosaicRelease);
  const size = { maxPx: XLSX_CROP_MAX_PX, quality: XLSX_CROP_QUALITY, maxAspect: XLSX_CROP_MAX_ASPECT };

  const measured = async (data: Buffer | null): Promise<ReportCrop | null> => {
    if (!data) return null;
    const meta = await sharp(data).metadata();
    return meta.width && meta.height ? { data, width: meta.width, height: meta.height } : null;
  };

  const crops = new Map<string, ReportCrop | null>();
  const failed: string[] = [];
  const photoTasks: (() => Promise<void>)[] = [];
  const mosaicTasks = new Map<string, (() => Promise<void>)[]>();
  const done = (id: string, crop: ReportCrop | null) => {
    crops.set(id, crop);
    if (!crop) failed.push(id);
  };

  for (const d of model.blades.flatMap((b) => b.damages)) {
    const f = d.finding;
    const region = f.region;
    if (!region || region.points.length === 0) continue;
    if (f.capture) {
      const { previewPath, originalPath, widthPx, heightPx } = f.capture;
      photoTasks.push(async () => {
        const one: ImageSource = (p) => source(p, "photo");
        done(d.findingId, await measured(await damageCrop(one, previewPath ?? originalPath, region, widthPx, heightPx, size)));
      });
      continue;
    }
    const m = f.mosaicId ? mosaicById.get(f.mosaicId) : undefined;
    if (!m || m.format !== "image") continue;
    shared.claim(m.path);
    let list = mosaicTasks.get(m.path);
    if (!list) mosaicTasks.set(m.path, (list = []));
    list.push(async () => {
      const data = await shared.use(m.path, () =>
        damageCrop(shared.src, m.path, region, m.widthPx ?? 0, m.heightPx ?? 0, size),
      );
      done(d.findingId, await measured(data));
    });
  }

  await Promise.all([...photoTasks, ...[...mosaicTasks.values()].flat()].map((t) => run(t)));

  return {
    crops: Object.fromEntries(model.blades.flatMap((b) => b.damages).map((d) => [d.findingId, crops.get(d.findingId) ?? null])),
    failed,
    missing: failed.length,
  };
}
