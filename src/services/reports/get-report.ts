import type { SupabaseClient } from "@supabase/supabase-js";
import { createLogger } from "@/lib/observability/logger";
import { noteHash, reportHash } from "@/lib/reports/hash";
import { buildReportModel } from "@/lib/reports/model";
import { renderReportPdf, type ReportImages } from "@/lib/reports/pdf/render";
import type { RawFinding, RawMosaic, ReportFormat, ReportLanguage, ReportModel, ReportRaw } from "@/lib/reports/types";
import { renderReportXlsx } from "@/lib/reports/xlsx";
import { SITE } from "@/lib/seo";
import type { Database } from "@/services/supabase/database.types";
import { buildReportImages, mediaSource } from "./build-images";
import { deeplFromEnv, type Translator } from "./deepl";
import type { ImageSource } from "./images";
import { loadReportRaw } from "./load";
import { ensureTranslations } from "./translations";

const log = createLogger("api.request");

/** Bucket privado de los reportes generados (solo el service role lo lee y escribe). */
export const REPORTS_BUCKET = "inspection-reports";

export const CONTENT_TYPES: Record<ReportFormat, string> = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/** Reintento de traducción de comentarios pendientes: como máximo cada 15 min. */
const RETRY_TRANSLATE_MS = 15 * 60_000;
/** Un candado de generación más viejo que esto se da por abandonado. */
const LOCK_STALE_MS = 120_000;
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
  buildImages: (model: ReportModel, src: ImageSource, mosaics?: RawMosaic[]) => Promise<ReportImages>;
  /** Por defecto `loadReportRaw` (inyectable en pruebas). */
  loadRaw?: (db: SupabaseClient<Database>, inspectionId: string) => Promise<ReportRaw | null>;
  /** Por defecto `setTimeout` (inyectable en pruebas). */
  sleep?: (ms: number) => Promise<void>;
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
};
const ROW_COLUMNS = "id, data_hash, storage_path, untranslated_count, last_translate_attempt_at";

/** Mayúsculas y sin espacios; sin caracteres que rompan un nombre de archivo. */
const codePart = (s: string) => s.toUpperCase().replace(/\s+/g, "").replace(/[\\/:*?"<>|]/g, "-");

/** `${PARQUE}-${MÁQUINA}-${6 hex de la huella}` en mayúsculas. */
export function reportCode(park: string, turbine: string, hash: string): string {
  return [codePart(park), codePart(turbine), hash.slice(0, 6).toUpperCase()].filter(Boolean).join("-");
}

export function reportPath(projectId: string, inspectionId: string, lang: ReportLanguage, format: ReportFormat): string {
  return `${projectId}/${inspectionId}/reporte-${lang}.${format}`;
}

/** Procesos en curso por (inspección, idioma, formato): la segunda petición espera la misma promesa. */
const inflight = new Map<string, Promise<ReportResult>>();

const withNotes = (findings: RawFinding[]) => findings.filter((f) => f.notes?.trim());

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
 * Entrega el reporte de una inspección aprobada: el guardado si su huella coincide con los datos actuales,
 * si no lo genera (candado en memoria y en BD), lo sube reemplazando al anterior y actualiza la fila.
 * En inglés completa traducciones (diccionario + DeepL) cuando no hay fila, cambió la huella o toca el
 * reintento de pendientes (cada 15 min); si no, usa las traducciones vigentes guardadas sin llamar a DeepL.
 */
export async function getReport(input: ReportInput, deps: ReportDeps): Promise<ReportResult> {
  const { inspectionId, lang, format } = input;
  const { db } = deps;
  const now = deps.now();

  const base = await (deps.loadRaw ?? loadReportRaw)(db, inspectionId);
  if (!base) throw new ReportNotFound();
  const projectId = base.inspection.projectId;
  const row = await readRow(db, inspectionId, lang, format);

  let raw: ReportRaw = { ...base, translations: {} };
  let untranslated = 0;
  let attempted = false;
  if (lang === "en") {
    raw = { ...base, translations: await storedTranslations(db, base.findings) };
    untranslated = withNotes(base.findings).filter((f) => !raw.translations[f.id]).length;
    const retryDue =
      row !== null &&
      row.untranslated_count > 0 &&
      (!row.last_translate_attempt_at || Date.parse(row.last_translate_attempt_at) <= now.getTime() - RETRY_TRANSLATE_MS);
    if (!row || row.data_hash !== reportHash(raw, "en", untranslated) || retryDue) {
      const t = await ensureTranslations(inspectionId, base.findings, { db, translator: deps.translator, now });
      raw = { ...base, translations: t.translations };
      untranslated = t.untranslatedCount;
      attempted = true;
    }
  }

  const hash = reportHash(raw, lang, untranslated);
  const code = reportCode(raw.park.name, raw.turbine.name, hash);
  const path = reportPath(projectId, inspectionId, lang, format);
  const contentType = CONTENT_TYPES[format];
  const result = (file: Buffer, reportId: string): ReportResult => ({
    file,
    filename: `Reporte_${code}_${lang.toUpperCase()}.${format}`,
    contentType,
    reportId,
    dataHash: hash,
    projectId,
  });

  /** Archivo guardado con esta misma huella, si sigue en Storage. */
  const cached = async (r: Row | null): Promise<Buffer | null> =>
    r && r.data_hash === hash ? deps.storage.download(r.storage_path ?? path) : null;

  /** Se entrega uno ya generado: si hubo intento de traducción, se registra igual (reintento cada 15 min). */
  const serve = async (file: Buffer, rowId: string) => {
    if (attempted) {
      const { error } = await db.from("inspection_reports").update({ last_translate_attempt_at: now.toISOString() }).eq("id", rowId);
      if (error) log.warn("reports.mark_attempt_failed", { inspectionId, lang, format, message: error.message });
    }
    return result(file, rowId);
  };

  const hit = await cached(row);
  if (hit && row) return serve(hit, row.id);

  const generate = async (): Promise<ReportResult> => {
    // La fila debe existir para poder tomar el candado.
    let rowId = row?.id ?? null;
    if (!rowId) {
      const { error } = await db
        .from("inspection_reports")
        .upsert(
          { inspection_id: inspectionId, project_id: projectId, language: lang, format },
          { onConflict: "inspection_id,language,format", ignoreDuplicates: true },
        );
      if (error) throw error;
      rowId = (await readRow(db, inspectionId, lang, format))?.id ?? null;
      if (!rowId) throw new Error("No se pudo crear la fila del reporte");
    }

    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let stamp = await tryLock(db, rowId, deps.now());
    for (let i = 0; !stamp && i < MAX_POLLS; i++) {
      // Otro proceso lo está generando: se espera a que deje el archivo con esta huella.
      await sleep(POLL_MS);
      const file = await cached(await readRowById(db, rowId));
      if (file) return serve(file, rowId);
      stamp = await tryLock(db, rowId, deps.now());
    }
    if (!stamp) throw new ReportBusy();

    let done = false;
    try {
      // Pudo terminarlo otro proceso entre la primera lectura y el candado.
      const file0 = await cached(await readRowById(db, rowId));
      if (file0) return await serve(file0, rowId);

      const started = Date.now();
      const model = buildReportModel(raw, {
        lang,
        siteUrl: deps.siteUrl.trim().replace(/\/+$/, ""),
        generatedAt: deps.now(),
        reportCode: code,
      });
      const file =
        format === "pdf"
          ? await deps.render.pdf(model, await deps.buildImages(model, deps.media, raw.mosaics))
          : await deps.render.xlsx(model);
      await deps.storage.upload(path, file, contentType);
      const { error } = await db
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
          ...(attempted ? { last_translate_attempt_at: now.toISOString() } : {}),
        })
        .eq("id", rowId);
      if (error) throw error;
      done = true;
      log.info("reports.generated", { inspectionId, lang, format, bytes: file.length, ms: Date.now() - started, untranslated });
      return result(file, rowId);
    } finally {
      if (!done) {
        // Solo libera su propio candado (si caducó y lo tomó otro proceso, no lo toca). Un fallo aquí no
        // tapa el error original: en el peor caso el candado caduca solo a los 120 s.
        try {
          const { error } = await db
            .from("inspection_reports")
            .update({ generating_since: null })
            .eq("id", rowId)
            .eq("generating_since", stamp);
          if (error) throw error;
        } catch (e) {
          log.warn("reports.unlock_failed", { inspectionId, lang, format, message: (e as { message?: string }).message ?? String(e) });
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
        const { data, error } = await bucket().download(p);
        if (error || !data) return null;
        return Buffer.from(await data.arrayBuffer());
      } catch {
        return null;
      }
    },
    async upload(p, buf, contentType) {
      const { error } = await bucket().upload(p, buf, { contentType, upsert: true, cacheControl: "0" });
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
  };
}
