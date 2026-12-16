import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createLogger } from "@/lib/observability/logger";
import { noteHash, reportHash } from "@/lib/reports/hash";
import { buildReportModel } from "@/lib/reports/model";
import { renderReportPdf } from "@/lib/reports/pdf/render";
import type {
  RawFinding, RawMosaic, ReportFormat, ReportLanguage, ReportModel, ReportRaw, XlsxCrops,
} from "@/lib/reports/types";
import { renderReportXlsx } from "@/lib/reports/xlsx";
import { SITE } from "@/lib/seo";
import type { Database } from "@/services/supabase/database.types";
import {
  buildReportCrops, buildReportImages, mediaSource, type BuildImagesOptions, type BuiltCrops, type BuiltImages,
} from "./build-images";
import { deeplFromEnv, type Translator } from "./deepl";
import type { ImageSource } from "./images";
import { createLimiter, maxConcurrentFromEnv, type Limiter } from "./limiter";
import { loadReportRaw } from "./load";
import { REPORTS_BUCKET, reportPath } from "./paths";
import { withTimeout, TimeoutError } from "./timeout";
import { ensureTranslations } from "./translations";

const log = createLogger("api.request");

export { REPORTS_BUCKET, reportPath };

export const CONTENT_TYPES: Record<ReportFormat, string> = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/** Reintento de traducción de comentarios pendientes: como máximo cada 15 min. */
const RETRY_TRANSLATE_MS = 15 * 60_000;
/** Un reporte con imágenes fallidas (quizá pasajeras) se regenera pasado este plazo; mismo ritmo que la traducción. */
const RETRY_MISSING_IMAGES_MS = RETRY_TRANSLATE_MS;
/**
 * Espera máxima por un hueco de generación del proceso (REPORTS_MAX_CONCURRENT); pasada, «se está generando»
 * (503). Corre antes del candado y del plazo de 90 s. Solo la espera el PDF.
 */
export const QUEUE_WAIT_MS = 25_000;
/**
 * Plazo de la subida del archivo generado a Storage (storage-js no acepta señal en `upload`: es una carrera): 30 s
 * más 2 s por MB, como mucho 60 s (`uploadTimeoutMs`). Vencido, cuenta como subida fallida: se entrega el archivo
 * sin tocar la fila.
 */
export const UPLOAD_TIMEOUT_MS = 30_000;
export const UPLOAD_TIMEOUT_MAX_MS = 60_000;
const UPLOAD_MS_PER_MB = 2_000;

/** Plazo de subida de un archivo de `bytes`: 30 s + 2 s por MB, como mucho 60 s. */
export function uploadTimeoutMs(bytes: number): number {
  return Math.min(UPLOAD_TIMEOUT_MAX_MS, UPLOAD_TIMEOUT_MS + Math.round((bytes / (1024 * 1024)) * UPLOAD_MS_PER_MB));
}
/** Un candado de generación más viejo que esto se da por abandonado. */
export const LOCK_STALE_MS = 120_000;
/**
 * Plazo de la generación (imágenes + render + subida), menor que la caducidad del candado: así nadie toma
 * el candado de un proceso que sigue trabajando.
 */
export const GENERATION_BUDGET_MS = 90_000;
/** Plazo de la descarga del reporte guardado; si se agota, cuenta como «no está» y se regenera. */
export const DOWNLOAD_TIMEOUT_MS = 15_000;
/** Espera por el candado de otro proceso: intervalos de 1 s hasta 60 s. */
const POLL_MS = 1000;
const MAX_POLLS = 60;

/** La inspección no existe, no está aprobada o se está borrando (→ 404). */
export class ReportNotFound extends Error {
  constructor() {
    super("Reporte no disponible");
    this.name = "ReportNotFound";
  }
}

/** Otro proceso está generando el mismo reporte y no terminó a tiempo (→ 503). */
export class ReportBusy extends Error {
  constructor() {
    super("El reporte se está generando");
    this.name = "ReportBusy";
  }
}

export type ReportStorage = {
  download(path: string): Promise<Buffer | null>;
  upload(path: string, buf: Buffer, contentType: string): Promise<void>;
  remove(path: string): Promise<void>;
};

export type ReportDeps = {
  /** Cliente de SERVICIO. */
  db: SupabaseClient<Database>;
  /** Bucket `inspection-reports`. */
  storage: ReportStorage;
  /** Fotos y mosaicos (`inspection-media`). */
  media: ImageSource;
  translator: Translator | null;
  siteUrl: string;
  now: () => Date;
  render: { pdf: typeof renderReportPdf; xlsx: typeof renderReportXlsx };
  buildImages: (
    model: ReportModel,
    src: ImageSource,
    mosaics?: RawMosaic[],
    opts?: BuildImagesOptions,
  ) => Promise<BuiltImages>;
  /** Recortes de los daños para la columna «Foto» del Excel. */
  buildCrops: (
    model: ReportModel,
    src: ImageSource,
    mosaics?: RawMosaic[],
    opts?: BuildImagesOptions,
  ) => Promise<BuiltCrops>;
  /** Por defecto `loadReportRaw` (inyectable en pruebas). */
  loadRaw?: (db: SupabaseClient<Database>, inspectionId: string) => Promise<ReportRaw | null>;
  /** Por defecto `setTimeout` (inyectable en pruebas). */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Plazos (por defecto DOWNLOAD_TIMEOUT_MS, GENERATION_BUDGET_MS, QUEUE_WAIT_MS y `uploadTimeoutMs` según el
   * tamaño); inyectables en pruebas.
   */
  timeouts?: { downloadMs?: number; generationMs?: number; queueMs?: number; uploadMs?: number };
  /** Huecos de generación del PDF; por defecto los del proceso (REPORTS_MAX_CONCURRENT, 1 si no se define). */
  limiter?: Limiter;
  /** Id de cada generación para su ruta en Storage; por defecto 8 hex al azar (inyectable en pruebas). */
  nonce?: () => string;
};

export type ReportInput = { inspectionId: string; lang: ReportLanguage; format: ReportFormat; userId: string };

export type ReportResult = {
  file: Buffer;
  filename: string;
  contentType: string;
  /** Para el registro de descargas. */
  reportId: string;
  dataHash: string;
  projectId: string;
};

type Row = {
  id: string;
  data_hash: string | null;
  storage_path: string | null;
  untranslated_count: number;
  last_translate_attempt_at: string | null;
  missing_images: number;
  generated_at: string | null;
};
const ROW_COLUMNS = "id, data_hash, storage_path, untranslated_count, last_translate_attempt_at, missing_images, generated_at";

/** Mayúsculas y sin espacios; sin caracteres que rompan un nombre de archivo. */
const codePart = (s: string) => s.toUpperCase().replace(/\s+/g, "").replace(/[\\/:*?"<>|]/g, "-");

/** `${PARQUE}-${MÁQUINA}-${6 hex de la huella}` en mayúsculas. */
export function reportCode(park: string, turbine: string, hash: string): string {
  return [codePart(park), codePart(turbine), hash.slice(0, 6).toUpperCase()].filter(Boolean).join("-");
}

/** Id de una generación para su ruta en Storage: 8 hex al azar. */
const newNonce = () => randomBytes(4).toString("hex");

/** Procesos en curso por (inspección, idioma, formato): la segunda petición espera la misma promesa. */
const inflight = new Map<string, Promise<ReportResult>>();

/**
 * Huecos de generación de PDF del proceso (imágenes + render + subida): acota CPU y memoria cuando varias
 * inspecciones se piden a la vez. Las peticiones del mismo reporte no cuentan aparte (comparten `inflight`). El
 * Excel (sin imágenes, barato) no los usa.
 */
const generationSlots = createLimiter(maxConcurrentFromEnv());

type Translated = Awaited<ReturnType<typeof ensureTranslations>>;
/**
 * Traducciones en curso por inspección (las traducciones son por daño, no por formato): descargas EN
 * simultáneas, en PDF o Excel, comparten una sola llamada a DeepL.
 */
const translating = new Map<string, Promise<Translated>>();

/** Clave: `${inspección}:full|dictionary` (un intento solo con diccionario no sustituye a uno con DeepL). */
function translateOnce(key: string, run: () => Promise<Translated>): Promise<Translated> {
  const pending = translating.get(key);
  if (pending) return pending;
  const p = run().finally(() => translating.delete(key));
  translating.set(key, p);
  return p;
}

const withNotes = (findings: RawFinding[]) => findings.filter((f) => f.notes?.trim());

/** Mensaje de un error de JS o de PostgREST/Storage (objetos con `message`). */
const messageOf = (e: unknown): string =>
  e instanceof Error
    ? e.message
    : typeof (e as { message?: unknown } | null)?.message === "string"
      ? (e as { message: string }).message
      : String(e);

/** Traducciones vigentes guardadas (hash del comentario actual), sin llamar a DeepL. */
async function storedTranslations(
  db: SupabaseClient<Database>,
  findings: RawFinding[],
): Promise<ReportRaw["translations"]> {
  const list = withNotes(findings);
  if (list.length === 0) return {};
  const hashOf = new Map(list.map((f) => [f.id, noteHash(f.notes!)]));
  const { data, error } = await db
    .from("finding_translations")
    .select("finding_id, source_hash, text")
    .in("finding_id", [...hashOf.keys()])
    .eq("language", "en");
  if (error) throw error;
  const out: ReportRaw["translations"] = {};
  for (const r of data ?? []) {
    if (hashOf.get(r.finding_id) === r.source_hash) out[r.finding_id] = { text: r.text, sourceHash: r.source_hash };
  }
  return out;
}

async function readRow(db: SupabaseClient<Database>, inspectionId: string, lang: string, format: string): Promise<Row | null> {
  const { data, error } = await db
    .from("inspection_reports")
    .select(ROW_COLUMNS)
    .eq("inspection_id", inspectionId)
    .eq("language", lang)
    .eq("format", format)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function readRowById(db: SupabaseClient<Database>, id: string): Promise<Row | null> {
  const { data, error } = await db.from("inspection_reports").select(ROW_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw error;
  return data;
}

/** Compare-and-set: toma el candado si está libre o caducado. Devuelve la marca puesta, o null. */
async function tryLock(db: SupabaseClient<Database>, id: string, now: Date): Promise<string | null> {
  const stamp = now.toISOString();
  const stale = new Date(now.getTime() - LOCK_STALE_MS).toISOString();
  // Dos updates condicionales (cada uno atómico) en lugar de un `or=` con timestamps en la URL.
  for (const cond of ["free", "stale"] as const) {
    const q = db.from("inspection_reports").update({ generating_since: stamp }).eq("id", id);
    const { data, error } = await (cond === "free" ? q.is("generating_since", null) : q.lt("generating_since", stale)).select("id");
    if (error) throw error;
    if (data && data.length > 0) return stamp;
  }
  return null;
}

/**
 * Entrega el reporte de una inspección aprobada: el guardado si su huella (datos + `siteUrl`) coincide y baja
 * a tiempo (con imágenes fallidas, solo durante 15 min); si no lo genera (el PDF, con hueco del proceso y espera de
 * 25 s; candado en memoria y en BD; plazo de 90 s), lo sube a una ruta propia de esa generación (huella + id), apunta
 * la fila a ella y borra la versión anterior; si la subida falla o pasa de su plazo (30–60 s según el tamaño),
 * entrega el archivo sin tocar la fila. En inglés, con comentarios pendientes, completa traducciones cuando no hay
 * fila o cambió la huella (con DeepL solo si no hubo intento en los últimos 15 min; si no, solo diccionario) o
 * cuando toca el reintento de 15 min; si no, usa las traducciones vigentes guardadas sin llamar a DeepL.
 */
export async function getReport(input: ReportInput, deps: ReportDeps): Promise<ReportResult> {
  const { inspectionId, lang, format } = input;
  const { db } = deps;
  const now = deps.now();
  const siteUrl = deps.siteUrl.trim().replace(/\/+$/, "");
  // Los enlaces «Ver imagen completa» llevan el dominio: si cambia SITE_URL, el archivo guardado ya no sirve.
  const hashExtra = { siteUrl };
  const downloadMs = deps.timeouts?.downloadMs ?? DOWNLOAD_TIMEOUT_MS;
  const budgetMs = deps.timeouts?.generationMs ?? GENERATION_BUDGET_MS;
  const queueMs = deps.timeouts?.queueMs ?? QUEUE_WAIT_MS;
  const limiter = deps.limiter ?? generationSlots;

  const base = await (deps.loadRaw ?? loadReportRaw)(db, inspectionId);
  if (!base) throw new ReportNotFound();
  const projectId = base.inspection.projectId;
  const row = await readRow(db, inspectionId, lang, format);

  let rowId: string | null = row?.id ?? null;
  /** La fila (inspección, idioma, formato) debe existir para registrar el intento y tomar el candado. */
  const ensureRow = async (): Promise<string> => {
    if (rowId) return rowId;
    const { error } = await db
      .from("inspection_reports")
      .upsert(
        { inspection_id: inspectionId, project_id: projectId, language: lang, format },
        { onConflict: "inspection_id,language,format", ignoreDuplicates: true },
      );
    if (error) throw error;
    rowId = (await readRow(db, inspectionId, lang, format))?.id ?? null;
    if (!rowId) throw new Error("No se pudo crear la fila del reporte");
    return rowId;
  };

  let raw: ReportRaw = { ...base, translations: {} };
  let untranslated = 0;
  if (lang === "en") {
    raw = { ...base, translations: await storedTranslations(db, base.findings) };
    untranslated = withNotes(base.findings).filter((f) => !raw.translations[f.id]).length;
    // DeepL como máximo cada 15 min por (inspección, en, formato). Dentro de ese plazo, si cambiaron los datos,
    // solo el diccionario (sin DeepL); fuera de él, intento completo con el traductor configurado.
    const last = row?.last_translate_attempt_at ? Date.parse(row.last_translate_attempt_at) : null;
    const throttled = last !== null && last > now.getTime() - RETRY_TRANSLATE_MS;
    const changed = !row || row.data_hash !== reportHash(raw, "en", untranslated, hashExtra);
    if (untranslated > 0 && (changed || !throttled)) {
      const translator = throttled ? null : deps.translator;
      const t = await translateOnce(`${inspectionId}:${throttled ? "dictionary" : "full"}`, () =>
        ensureTranslations(inspectionId, base.findings, { db, translator, now }),
      );
      raw = { ...base, translations: t.translations };
      untranslated = t.untranslatedCount;
      if (!throttled) {
        // El intento queda registrado en cuanto ocurre, aunque luego falle la generación: el siguiente
        // reintento espera sus 15 min. Un fallo al registrarlo no impide la descarga.
        try {
          const id = await ensureRow();
          const { error } = await db
            .from("inspection_reports")
            .update({ last_translate_attempt_at: now.toISOString() })
            .eq("id", id);
          if (error) throw error;
        } catch (e) {
          log.warn("reports.mark_attempt_failed", { inspectionId, lang, format, message: messageOf(e) });
        }
      }
    }
  }

  const hash = reportHash(raw, lang, untranslated, hashExtra);
  const code = reportCode(raw.park.name, raw.turbine.name, hash);
  const contentType = CONTENT_TYPES[format];
  const result = (file: Buffer, reportId: string): ReportResult => ({
    file,
    filename: `Reporte_${code}_${lang.toUpperCase()}.${format}`,
    contentType,
    reportId,
    dataHash: hash,
    projectId,
  });

  /**
   * Archivo guardado con esta misma huella, si sigue en Storage y baja a tiempo (si no, se regenera). Se lee SIEMPRE
   * de la ruta de la fila (nunca de una recalculada); sin ruta no hay guardado. Si se generó con imágenes fallidas,
   * sirve solo durante 15 min: después se regenera por si el fallo fue pasajero.
   */
  const cached = async (r: Row | null): Promise<Buffer | null> => {
    if (!r || r.data_hash !== hash || !r.storage_path) return null;
    if (r.missing_images > 0) {
      const at = r.generated_at ? Date.parse(r.generated_at) : Number.NaN;
      if (!(at > deps.now().getTime() - RETRY_MISSING_IMAGES_MS)) return null;
    }
    return withTimeout(
      deps.storage.download(r.storage_path).catch(() => null),
      downloadMs,
      () => {
        log.warn("reports.cache_download_timeout", { inspectionId, lang, format, ms: downloadMs });
        return null;
      },
    );
  };

  const hit = await cached(row);
  if (hit && row) return result(hit, row.id);

  const generate = async (): Promise<ReportResult> => {
    // PDF y Excel pasan por la misma cola: el Excel también descarga fotos y mosaicos (el recorte de cada daño).
    // Hueco del proceso ANTES de la fila, el candado y el plazo de 90 s: la espera en cola no consume el plazo
    // ni retiene el candado de BD. Se suelta cuando termina el trabajo real (no al vencer el plazo).
    const release = await limiter.acquire(queueMs);
    if (!release) {
      log.warn("reports.queue_timeout", { inspectionId, lang, format, ms: queueMs });
      throw new ReportBusy();
    }
    let running: Promise<unknown> | null = null;
    try {
      return await generateLocked((p) => (running = p));
    } finally {
      const settled = running as Promise<unknown> | null;
      if (settled) settled.then(release, release);
      else release();
    }
  };

  /** Generación (el PDF ya con su hueco); `track` recibe el trabajo en curso (imágenes, render y subida). */
  const generateLocked = async (track: (p: Promise<unknown>) => void): Promise<ReportResult> => {
    const id = await ensureRow();

    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let stamp = await tryLock(db, id, deps.now());
    for (let i = 0; !stamp && i < MAX_POLLS; i++) {
      // Otro proceso (otra instancia) lo está generando: se espera, con el hueco tomado, a que deje el archivo
      // con esta huella. Es raro (solo la primera generación simultánea en dos instancias).
      await sleep(POLL_MS);
      const file = await cached(await readRowById(db, id));
      if (file) return result(file, id);
      stamp = await tryLock(db, id, deps.now());
    }
    if (!stamp) throw new ReportBusy();

    let done = false;
    try {
      // Pudo terminarlo otro proceso entre la primera lectura y el candado.
      const current = await readRowById(db, id);
      const file0 = await cached(current);
      if (file0) return result(file0, id);
      // Versión a la que apunta la fila antes de generar: se borra cuando la fila ya apunte a la nueva.
      const previous = current?.storage_path ?? null;
      // Una ruta por generación (huella + id al azar): una subida tardía de otra generación, aunque sea de la misma
      // huella, nunca pisa el archivo al que apunta la fila.
      const path = reportPath(projectId, inspectionId, lang, format, hash, (deps.nonce ?? newNonce)());

      const started = Date.now();
      // Se aborta al vencer el plazo: las imágenes pendientes salen en null, las de la cola no se descargan y no se
      // renderiza ni sube nada (el hueco se suelta en cuanto el trabajo se detiene).
      const budget = new AbortController();
      const expired = () => budget.signal.aborted;
      const work = async (): Promise<{ out: Buffer; stored: boolean; missing: number }> => {
        const model = buildReportModel(raw, { lang, siteUrl, generatedAt: deps.now(), reportCode: code });
        let out: Buffer;
        let missing = 0;
        if (format === "pdf") {
          const images = await deps.buildImages(model, deps.media, raw.mosaics, { signal: budget.signal });
          missing = images.missing;
          if (expired()) throw new TimeoutError("Generación del reporte", budgetMs);
          out = await deps.render.pdf(model, images);
        } else {
          const built = await deps.buildCrops(model, deps.media, raw.mosaics, { signal: budget.signal });
          missing = built.missing;
          if (expired()) throw new TimeoutError("Generación del reporte", budgetMs);
          // Al Excel: el recorte de cada daño que lo tiene y null en los que fallaron («Imagen no disponible»); un
          // daño sin foto que mostrar (sin región, mosaico DZI) no va en el mapa y su celda queda vacía.
          const failed = new Set(built.failed);
          const crops: XlsxCrops = {};
          for (const [id, crop] of Object.entries(built.crops)) {
            if (crop) crops[id] = crop;
            else if (failed.has(id)) crops[id] = null;
          }
          out = await deps.render.xlsx(model, crops);
        }
        // Vencido el plazo el candado ya se liberó: no se sube nada (otro proceso puede estar generando).
        if (expired()) throw new TimeoutError("Generación del reporte", budgetMs);
        // Subida con plazo propio (según el tamaño); un error o el plazo vencido → el archivo ya está hecho: se
        // entrega igual, sin tocar la fila, y la próxima descarga lo vuelve a generar. Si la subida llega después,
        // queda huérfana en la ruta de su huella (nunca se sirve en lugar de otra versión).
        const uploadMs = deps.timeouts?.uploadMs ?? uploadTimeoutMs(out.length);
        const failure = await withTimeout(
          Promise.resolve()
            .then(() => deps.storage.upload(path, out, contentType))
            .then(() => null, (e: unknown) => messageOf(e)),
          uploadMs,
          () => `timeout ${uploadMs} ms`,
        );
        if (failure !== null) {
          log.warn("reports.cache_upload_failed", { inspectionId, lang, format, message: failure });
          return { out, stored: false, missing };
        }
        return { out, stored: true, missing };
      };
      const job = work();
      track(job);
      const { out: file, stored, missing } = await withTimeout(job, budgetMs, () => {
        budget.abort();
        throw new TimeoutError("Generación del reporte", budgetMs);
      });
      // Sin archivo en Storage la fila no cambia (el finally libera el candado).
      if (!stored) return result(file, id);

      // Solo con su propio candado: si caducó y lo tomó otro proceso, no se toca la fila (la actualiza él).
      const { data: updated, error } = await db
        .from("inspection_reports")
        .update({
          data_hash: hash,
          storage_path: path,
          report_code: code,
          size_bytes: file.length,
          generated_at: deps.now().toISOString(),
          generated_by: input.userId,
          generating_since: null,
          untranslated_count: untranslated,
          missing_images: missing,
        })
        .eq("id", id)
        .eq("generating_since", stamp)
        .select("id");
      if (error) throw error;
      done = true;
      if (!updated || updated.length === 0) {
        log.warn("reports.lock_lost", { inspectionId, lang, format });
      } else if (previous && previous !== path) {
        // Siempre otra ruta (cada generación lleva su id); la comparación solo evita borrar la propia.
        // Mejor esfuerzo y sin esperar: si falla, queda huérfano (se borra con la inspección); nunca falla la
        // descarga.
        void Promise.resolve()
          .then(() => deps.storage.remove(previous))
          .catch((e) =>
            log.warn("reports.previous_remove_failed", {
              inspectionId, lang, format, path: previous, message: messageOf(e),
            }),
          );
      }
      log.info("reports.generated", {
        inspectionId, lang, format, bytes: file.length, ms: Date.now() - started, untranslated, missingImages: missing,
      });
      return result(file, id);
    } finally {
      if (!done) {
        // Solo libera su propio candado (si caducó y lo tomó otro proceso, no lo toca). Un fallo aquí no
        // tapa el error original: en el peor caso el candado caduca solo a los 120 s.
        try {
          const { error } = await db
            .from("inspection_reports")
            .update({ generating_since: null })
            .eq("id", id)
            .eq("generating_since", stamp);
          if (error) throw error;
        } catch (e) {
          log.warn("reports.unlock_failed", { inspectionId, lang, format, message: messageOf(e) });
        }
      }
    }
  };

  const key = `${inspectionId}:${lang}:${format}`;
  const pending = inflight.get(key);
  if (pending) return pending;
  const p = generate().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Storage de reportes sobre el bucket privado `inspection-reports` (cliente de servicio). */
export function reportStorage(db: SupabaseClient<Database>): ReportStorage {
  const bucket = () => db.storage.from(REPORTS_BUCKET);
  return {
    async download(p) {
      try {
        const { data, error } = await bucket().download(p, {}, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
        if (error || !data) return null;
        return Buffer.from(await data.arrayBuffer());
      } catch {
        return null;
      }
    },
    // Sin señal: storage-js no la acepta en `upload`. El orquestador le pone plazo (`uploadTimeoutMs`).
    async upload(p, buf, contentType) {
      const { error } = await bucket().upload(p, buf, { contentType, upsert: true, cacheControl: "0" });
      if (error) throw error;
    },
    async remove(p) {
      const { error } = await bucket().remove([p]);
      if (error) throw error;
    },
  };
}

/** Dependencias reales: cliente de servicio, Storage, DeepL (si hay clave), SITE_URL y los renderizadores. */
export function reportDeps(service: SupabaseClient<Database>): ReportDeps {
  return {
    db: service,
    storage: reportStorage(service),
    media: mediaSource(service),
    translator: deeplFromEnv(),
    siteUrl: SITE.url,
    now: () => new Date(),
    render: { pdf: renderReportPdf, xlsx: renderReportXlsx },
    buildImages: buildReportImages,
    buildCrops: buildReportCrops,
  };
}
