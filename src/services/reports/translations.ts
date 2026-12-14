import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import { createLogger } from "@/lib/observability/logger";
import { noteHash } from "@/lib/reports/hash";
import { planTranslations } from "@/lib/reports/translate";
import type { RawFinding, ReportRaw } from "@/lib/reports/types";
import type { Translator } from "./deepl";

const log = createLogger("api.request");
const SETTING_KEY = "deepl_glossary";

type Deps = { db: SupabaseClient<Database>; translator: Translator | null; now: Date };
type Translations = ReportRaw["translations"];

/**
 * Deja en `finding_translations` la traducción al inglés vigente de cada comentario (diccionario propio y, si hay
 * clave, DeepL) y devuelve el mapa vigente. Nunca lanza por fallos del traductor: esos comentarios quedan sin traducir.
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

  const { data: glossary, error: glErr } = await db
    .from("translation_glossary")
    .select("source_es, target_en, kind");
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

  async function save(entries: { id: string; text: string }[], origin: "dictionary" | "deepl") {
    if (entries.length === 0) return;
    const { error } = await db
      .from("finding_translations")
      .upsert(entries.map((e) => toRow(e.id, e.text, origin)), { onConflict: "finding_id,language" });
    if (error) throw error;
    for (const e of entries) translations[e.id] = { text: e.text, sourceHash: hashOf.get(e.id)! };
  }

  await save(plan.fromDictionary, "dictionary");

  if (plan.toMachine.length > 0 && translator) {
    try {
      let glossaryId: string | null = null;
      try {
        glossaryId = await syncGlossaryIfNeeded(db, translator, terms);
      } catch (e) {
        // Sin glosario se traduce igual; `dirty` y el id viejo quedan como estaban para reintentar luego.
        log.warn("reports.glossary_sync_failed", {
          status: (e as { status?: number }).status ?? null,
          message: e instanceof Error ? e.message : String(e),
        });
      }
      const unique = [...new Set(plan.toMachine.map((m) => m.text))];
      const out = await translator.translate(unique, glossaryId);
      const byText = new Map(unique.map((t, i) => [t, out[i]]));
      await save(
        plan.toMachine.map((m) => ({ id: m.id, text: byText.get(m.text)! })),
        "deepl",
      );
    } catch (e) {
      log.warn("reports.translation_failed", {
        status: (e as { status?: number }).status ?? null,
        message: e instanceof Error ? e.message : String(e),
        count: plan.toMachine.length,
      });
    }
  }

  const untranslatedCount = withNotes.filter((f) => !translations[f.id]).length;
  return { translations, untranslatedCount };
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
