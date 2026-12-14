import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import { createLogger } from "@/lib/observability/logger";
import { noteHash } from "@/lib/reports/hash";
import { planTranslations } from "@/lib/reports/translate";
import type { RawFinding, ReportRaw } from "@/lib/reports/types";
import type { Translator } from "./deepl";
import { withTimeout } from "./timeout";

const log = createLogger("api.request");
const SETTING_KEY = "deepl_glossary";

/**
 * Plazo total del paso de DeepL (sincronizar el glosario + traducir), por debajo de lo que el cliente puede esperar
 * el reporte. Vencido, esos comentarios salen sin traducir; lo que DeepL entregue tarde se guarda para la próxima si
 * nada lo cambió mientras tanto (traducción manual o vigente, comentario editado).
 */
export const MACHINE_DEADLINE_MS = 12_000;

type Deps = {
  db: SupabaseClient<Database>;
  translator: Translator | null;
  now: Date;
  /** Por defecto MACHINE_DEADLINE_MS (inyectable en pruebas). */
  machineDeadlineMs?: number;
};
type Translations = ReportRaw["translations"];
type Entry = { id: string; text: string };

const errorInfo = (e: unknown) => ({
  status: (e as { status?: number }).status ?? null,
  message: e instanceof Error ? e.message : String(e),
});

/**
 * Deja en `finding_translations` la traducción al inglés vigente de cada comentario (diccionario propio y, si hay
 * clave, DeepL) y devuelve el mapa vigente. Nunca lanza por fallos ni demoras del traductor: esos comentarios
 * quedan sin traducir.
 */
export async function ensureTranslations(
  _inspectionId: string,
  findings: RawFinding[],
  deps: Deps,
): Promise<{ translations: Translations; untranslatedCount: number }> {
  const { db, translator, now } = deps;
  const withNotes = findings.filter((f) => f.notes?.trim());
  if (withNotes.length === 0) return { translations: {}, untranslatedCount: 0 };

  const ids = withNotes.map((f) => f.id);
  const hashOf = new Map(withNotes.map((f) => [f.id, noteHash(f.notes!.trim())]));

  const { data: rows, error: rowsErr } = await db
    .from("finding_translations")
    .select("finding_id, source_hash, text, origin")
    .in("finding_id", ids)
    .eq("language", "en");
  if (rowsErr) throw rowsErr;

  const translations: Translations = {};
  const current: Record<string, { sourceHash: string }> = {};
  for (const r of rows ?? []) {
    if (hashOf.get(r.finding_id) === r.source_hash) {
      translations[r.finding_id] = { text: r.text, sourceHash: r.source_hash };
      current[r.finding_id] = { sourceHash: r.source_hash };
    }
  }

  // Más reciente primero: entre frases duplicadas (con y sin acentos) gana la última editada, siempre la misma.
  const { data: glossary, error: glErr } = await db
    .from("translation_glossary")
    .select("source_es, target_en, kind")
    .order("updated_at", { ascending: false });
  if (glErr) throw glErr;
  const phrases = (glossary ?? []).filter((g) => g.kind === "phrase");
  const terms = (glossary ?? []).filter((g) => g.kind === "term").map((g) => ({ source_es: g.source_es, target_en: g.target_en }));

  const plan = planTranslations(withNotes, current, phrases);
  const stamp = now.toISOString();
  const toRow = (id: string, text: string, origin: "dictionary" | "deepl") => ({
    finding_id: id,
    language: "en",
    source_hash: hashOf.get(id)!,
    text,
    origin,
    updated_at: stamp,
  });

  async function upsert(entries: Entry[], origin: "dictionary" | "deepl") {
    if (entries.length === 0) return;
    const { error } = await db
      .from("finding_translations")
      .upsert(entries.map((e) => toRow(e.id, e.text, origin)), { onConflict: "finding_id,language" });
    if (error) throw error;
  }
  async function save(entries: Entry[], origin: "dictionary" | "deepl") {
    await upsert(entries, origin);
    for (const e of entries) translations[e.id] = { text: e.text, sourceHash: hashOf.get(e.id)! };
  }

  await save(plan.fromDictionary, "dictionary");

  if (plan.toMachine.length > 0 && translator) {
    const count = plan.toMachine.length;
    const deadlineMs = deps.machineDeadlineMs ?? MACHINE_DEADLINE_MS;
    let late = false;
    const machine = machineTranslate(db, translator, terms, plan.toMachine).catch((e) => {
      log.warn("reports.translation_failed", { ...errorInfo(e), count });
      return null;
    });
    const entries = await withTimeout(machine, deadlineMs, () => {
      late = true;
      log.warn("reports.translation_deadline", { ms: deadlineMs, count });
      return null;
    });
    if (entries) {
      try {
        await save(entries, "deepl");
      } catch (e) {
        log.warn("reports.translation_failed", { ...errorInfo(e), count });
      }
    } else if (late) {
      // Esta descarga sale sin traducir (el mapa devuelto no se toca); lo que llegue tarde queda para la próxima,
      // salvo lo que cambió mientras tanto.
      void machine
        .then(async (got) => (got ? upsert(await stillPending(db, got, hashOf), "deepl") : undefined))
        .catch((e) => log.warn("reports.translation_late_save_failed", { ...errorInfo(e), count }));
    }
  }

  const untranslatedCount = withNotes.filter((f) => !translations[f.id]).length;
  return { translations, untranslatedCount };
}

/**
 * De lo que DeepL entregó después del plazo, lo que aún se puede guardar: relee las traducciones y los comentarios
 * y descarta el daño cuya traducción ahora es manual o ya está vigente (llegó por otra vía), o cuyo comentario
 * cambió o se borró (el texto tardío es de otra versión). `hashOf`: huella del comentario que se tradujo. Queda una
 * ventana mínima entre esta lectura y la escritura; lanza si la lectura falla (no se escribe nada).
 */
async function stillPending(db: SupabaseClient<Database>, late: Entry[], hashOf: Map<string, string>): Promise<Entry[]> {
  const ids = late.map((e) => e.id);
  const [rowsRes, notesRes] = await Promise.all([
    db.from("finding_translations").select("finding_id, source_hash, origin").in("finding_id", ids).eq("language", "en"),
    db.from("findings").select("id, notes").in("id", ids),
  ]);
  if (rowsRes.error) throw rowsRes.error;
  if (notesRes.error) throw notesRes.error;
  const noteNow = new Map<string, string>();
  for (const f of notesRes.data ?? []) {
    const notes = f.notes?.trim();
    if (notes) noteNow.set(f.id, noteHash(notes));
  }
  const rowNow = new Map((rowsRes.data ?? []).map((r) => [r.finding_id, r]));
  return late.filter((e) => {
    const hash = noteNow.get(e.id);
    if (!hash || hash !== hashOf.get(e.id)) return false;
    const row = rowNow.get(e.id);
    return !row || (row.origin !== "manual" && row.source_hash !== hash);
  });
}

/** Glosario (si hace falta) y traducción con DeepL de los textos distintos; lanza si DeepL falla. */
async function machineTranslate(
  db: SupabaseClient<Database>,
  translator: Translator,
  terms: { source_es: string; target_en: string }[],
  toMachine: Entry[],
): Promise<Entry[]> {
  let glossaryId: string | null = null;
  try {
    glossaryId = await syncGlossaryOnce(db, translator, terms);
  } catch (e) {
    // Sin glosario se traduce igual; `dirty` y el id viejo quedan como estaban para reintentar luego.
    log.warn("reports.glossary_sync_failed", errorInfo(e));
  }
  const unique = [...new Set(toMachine.map((m) => m.text))];
  const out = await translator.translate(unique, glossaryId);
  const byText = new Map(unique.map((t, i) => [t, out[i]]));
  return toMachine.map((m) => ({ id: m.id, text: byText.get(m.text)! }));
}

/** Sincronización del glosario en curso en este proceso: traducciones simultáneas (otras inspecciones) la comparten. */
let glossarySync: Promise<string | null> | null = null;

function syncGlossaryOnce(
  db: SupabaseClient<Database>,
  translator: Translator,
  terms: { source_es: string; target_en: string }[],
): Promise<string | null> {
  if (!glossarySync) {
    glossarySync = syncGlossaryIfNeeded(db, translator, terms).finally(() => {
      glossarySync = null;
    });
  }
  return glossarySync;
}

/** Sincroniza el glosario de DeepL si está pendiente; devuelve su id (o null si no hay términos). */
async function syncGlossaryIfNeeded(
  db: SupabaseClient<Database>,
  translator: Translator,
  terms: { source_es: string; target_en: string }[],
): Promise<string | null> {
  if (terms.length === 0) return null;
  const { data: row, error } = await db
    .from("report_settings")
    .select("value, updated_at")
    .eq("key", SETTING_KEY)
    .maybeSingle();
  if (error) throw error;

  const value = (row?.value ?? null) as { id?: string | null; dirty?: boolean } | null;
  const oldId = value?.id ?? null;
  if (row && !value?.dirty && oldId) return oldId;

  const newId = await translator.syncGlossary(terms, oldId);

  if (!row) {
    const { error: upErr } = await db
      .from("report_settings")
      .upsert({ key: SETTING_KEY, value: { id: newId, dirty: false } });
    if (upErr) throw upErr;
    return newId;
  }
  // Compare-and-set: solo limpia `dirty` si el diccionario no cambió mientras sincronizábamos.
  const { data: hit, error: casErr } = await db
    .from("report_settings")
    .update({ value: { id: newId, dirty: false } })
    .eq("key", SETTING_KEY)
    .eq("updated_at", row.updated_at)
    .select("key");
  if (casErr) throw casErr;
  if (!hit || hit.length === 0) {
    const { error: keepErr } = await db
      .from("report_settings")
      .update({ value: { id: newId, dirty: true } })
      .eq("key", SETTING_KEY);
    if (keepErr) throw keepErr;
  }
  return newId;
}
