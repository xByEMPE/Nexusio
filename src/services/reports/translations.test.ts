import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import { noteHash } from "@/lib/reports/hash";
import type { RawFinding } from "@/lib/reports/types";
import type { Translator } from "./deepl";
import { createDeepL, TranslatorError } from "./deepl";
import { ensureTranslations, MACHINE_DEADLINE_MS } from "./translations";

type TRow = { finding_id: string; language: string; source_hash: string; text: string; origin: string };
type Setting = { key: string; value: { id: string | null; dirty: boolean }; updated_at: string };
type Glossary = { source_es: string; target_en: string; kind: "term" | "phrase"; updated_at?: string };

/** BD falsa en memoria con la forma del cliente Supabase que usa ensureTranslations. */
function fakeDb(init: {
  translations?: TRow[];
  glossary?: Glossary[];
  setting?: Setting | null;
  onGlossaryRead?: () => void;
  /** Comentarios actuales de los daños (los relee el guardado tardío de DeepL). */
  findings?: { id: string; notes: string | null }[];
}) {
  const state = {
    translations: [...(init.translations ?? [])],
    findings: [...(init.findings ?? [])],
    glossary: init.glossary ?? [],
    setting: init.setting === undefined ? null : init.setting,
    upserts: [] as TRow[][],
    settingWrites: [] as unknown[],
  };
  const db = {
    from(table: string) {
      if (table === "finding_translations") {
        return {
          select: () => ({
            in: (_c: string, ids: string[]) => ({
              eq: async (_l: string, lang: string) => ({
                data: state.translations.filter((r) => ids.includes(r.finding_id) && r.language === lang),
                error: null,
              }),
            }),
          }),
          upsert: async (rows: TRow[], opts: { onConflict: string }) => {
            expect(opts.onConflict).toBe("finding_id,language");
            state.upserts.push(rows);
            for (const r of rows) {
              const i = state.translations.findIndex((t) => t.finding_id === r.finding_id && t.language === r.language);
              if (i >= 0) state.translations[i] = r;
              else state.translations.push(r);
            }
            return { error: null };
          },
        };
      }
      if (table === "findings") {
        return {
          select: () => ({
            in: async (_c: string, ids: string[]) => ({
              data: state.findings.filter((f) => ids.includes(f.id)).map((f) => ({ ...f })),
              error: null,
            }),
          }),
        };
      }
      if (table === "translation_glossary") {
        const result = (rows: Glossary[]) => ({ data: rows, error: null });
        return {
          select: () => ({
            // Como PostgREST: sin order, el orden de la tabla (aquí, el de inserción).
            then: (res: (v: unknown) => unknown) => Promise.resolve(result(state.glossary)).then(res),
            order: async (col: keyof Glossary, o: { ascending: boolean }) => {
              const sorted = [...state.glossary].sort((x, y) => String(x[col] ?? "").localeCompare(String(y[col] ?? "")));
              return result(o.ascending ? sorted : sorted.reverse());
            },
          }),
        };
      }
      if (table === "report_settings") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: state.setting, error: null }) }),
          }),
          upsert: async (row: Setting) => {
            state.settingWrites.push(row);
            state.setting = { ...row, updated_at: "t-new" };
            return { error: null };
          },
          update: (patch: { value: Setting["value"] }) => {
            const conds: Record<string, string> = {};
            const q = {
              eq(col: string, v: string) {
                conds[col] = v;
                return q;
              },
              select: async () => {
                state.settingWrites.push({ patch, conds });
                if (state.setting && (conds.updated_at === undefined || conds.updated_at === state.setting.updated_at)) {
                  state.setting = { ...state.setting, value: patch.value };
                  return { data: [{ key: "deepl_glossary" }], error: null };
                }
                return { data: [], error: null };
              },
              then: (res: (v: unknown) => void) => {
                state.settingWrites.push({ patch, conds });
                if (state.setting) state.setting = { ...state.setting, value: patch.value };
                res({ error: null });
              },
            };
            return q;
          },
        };
      }
      throw new Error(`tabla inesperada ${table}`);
    },
  };
  return { db: db as unknown as SupabaseClient<Database>, state };
}

const finding = (id: string, notes: string | null): RawFinding =>
  ({ id, notes }) as unknown as RawFinding;
const now = new Date("2026-12-14T00:00:00Z");
const phrase: Glossary = { source_es: "Perdida de guardapolvo", target_en: "Dust boot missing", kind: "phrase" };
const term: Glossary = { source_es: "raíz", target_en: "root", kind: "term" };

function translatorMock(impl?: Partial<Translator>) {
  return {
    translate: vi.fn(async (texts: string[]) => texts.map((t) => `EN:${t}`)),
    syncGlossary: vi.fn(async () => "gnew"),
    ...impl,
  } satisfies Translator;
}

describe("ensureTranslations", () => {
  it("el diccionario cubre la nota: upsert dictionary sin llamar al translator", async () => {
    const { db, state } = fakeDb({ glossary: [phrase, term], setting: { key: "deepl_glossary", value: { id: "g", dirty: false }, updated_at: "t1" } });
    const tr = translatorMock();
    const r = await ensureTranslations("i1", [finding("a", "Pérdida de guardapolvo.")], { db, translator: tr, now });
    expect(tr.translate).not.toHaveBeenCalled();
    expect(state.upserts[0]![0]).toMatchObject({ finding_id: "a", language: "en", text: "Dust boot missing", origin: "dictionary", source_hash: noteHash("Pérdida de guardapolvo.") });
    expect(r.translations.a?.text).toBe("Dust boot missing");
    expect(r.untranslatedCount).toBe(0);
  });

  it("translator null → untranslatedCount = notas no cubiertas; vacíos no cuentan", async () => {
    const { db, state } = fakeDb({ glossary: [phrase] });
    const r = await ensureTranslations(
      "i1",
      [finding("a", "Pérdida de guardapolvo"), finding("b", "otra nota"), finding("c", null), finding("d", "  ")],
      { db, translator: null, now },
    );
    expect(r.untranslatedCount).toBe(1);
    expect(Object.keys(r.translations)).toEqual(["a"]);
    expect(state.translations.map((t) => t.finding_id)).toEqual(["a"]);
  });

  it("translator que lanza → igual que null y nada guardado de DeepL", async () => {
    const { db, state } = fakeDb({ glossary: [term], setting: { key: "deepl_glossary", value: { id: "g", dirty: false }, updated_at: "t1" } });
    const tr = translatorMock({ translate: vi.fn(async () => { throw new Error("boom"); }) });
    const r = await ensureTranslations("i1", [finding("b", "otra nota")], { db, translator: tr, now });
    expect(r.untranslatedCount).toBe(1);
    expect(r.translations).toEqual({});
    expect(state.translations).toEqual([]);
  });

  it("dirty=true → syncGlossary (solo términos) antes de traducir y dirty=false después", async () => {
    const { db, state } = fakeDb({ glossary: [phrase, term], setting: { key: "deepl_glossary", value: { id: "viejo", dirty: true }, updated_at: "t1" } });
    const order: string[] = [];
    const tr = translatorMock({
      syncGlossary: vi.fn(async () => { order.push("sync"); return "gnew"; }),
      translate: vi.fn(async (t: string[]) => { order.push("translate"); return t.map((x) => `EN:${x}`); }),
    });
    const r = await ensureTranslations("i1", [finding("b", "grieta en la raíz")], { db, translator: tr, now });
    expect(order).toEqual(["sync", "translate"]);
    expect(tr.syncGlossary).toHaveBeenCalledWith([{ source_es: "raíz", target_en: "root" }], "viejo");
    expect(tr.translate).toHaveBeenCalledWith(["grieta en la raíz"], "gnew");
    expect(state.setting?.value).toEqual({ id: "gnew", dirty: false });
    expect(state.translations[0]).toMatchObject({ origin: "deepl", text: "EN:grieta en la raíz" });
    expect(r.untranslatedCount).toBe(0);
  });

  it("diccionario editado durante la sincronización → guarda id nuevo pero sigue dirty", async () => {
    const setting: Setting = { key: "deepl_glossary", value: { id: "viejo", dirty: true }, updated_at: "t1" };
    const { db, state } = fakeDb({ glossary: [term], setting });
    const tr = translatorMock({
      syncGlossary: vi.fn(async () => {
        state.setting = { ...setting, updated_at: "t2" }; // el trigger tocó la fila durante el sync
        return "gnew";
      }),
    });
    await ensureTranslations("i1", [finding("b", "nota")], { db, translator: tr, now });
    expect(state.setting?.value).toEqual({ id: "gnew", dirty: true });
  });

  it("sin fila deepl_glossary → se trata como dirty, sincroniza y hace upsert", async () => {
    const { db, state } = fakeDb({ glossary: [term], setting: null });
    const tr = translatorMock();
    await ensureTranslations("i1", [finding("b", "nota")], { db, translator: tr, now });
    expect(tr.syncGlossary).toHaveBeenCalledWith([{ source_es: "raíz", target_en: "root" }], null);
    expect(state.setting?.value).toEqual({ id: "gnew", dirty: false });
  });

  it("sin términos → no sincroniza y traduce con glossary_id null", async () => {
    const { db } = fakeDb({ glossary: [phrase], setting: null });
    const tr = translatorMock();
    await ensureTranslations("i1", [finding("b", "nota")], { db, translator: tr, now });
    expect(tr.syncGlossary).not.toHaveBeenCalled();
    expect(tr.translate).toHaveBeenCalledWith(["nota"], null);
  });

  it("textos repetidos se deduplican antes de llamar a DeepL y se reparten a cada daño", async () => {
    const { db } = fakeDb({ glossary: [], setting: { key: "deepl_glossary", value: { id: null, dirty: false }, updated_at: "t1" } });
    const tr = translatorMock();
    const r = await ensureTranslations("i1", [finding("a", "Grieta"), finding("b", "Grieta"), finding("c", "Otra")], { db, translator: tr, now });
    expect(tr.translate).toHaveBeenCalledWith(["Grieta", "Otra"], null);
    expect(r.translations.a?.text).toBe("EN:Grieta");
    expect(r.translations.b?.text).toBe("EN:Grieta");
    expect(r.translations.c?.text).toBe("EN:Otra");
  });

  it("fila manual vigente no se toca; manual con hash viejo sí se reemplaza", async () => {
    const { db, state } = fakeDb({
      glossary: [],
      setting: { key: "deepl_glossary", value: { id: null, dirty: false }, updated_at: "t1" },
      translations: [
        { finding_id: "a", language: "en", source_hash: noteHash("nota a"), text: "MI TEXTO", origin: "manual" },
        { finding_id: "b", language: "en", source_hash: "viejo", text: "OLD", origin: "manual" },
      ],
    });
    const tr = translatorMock();
    const r = await ensureTranslations("i1", [finding("a", "nota a"), finding("b", "nota b")], { db, translator: tr, now });
    expect(tr.translate).toHaveBeenCalledWith(["nota b"], null);
    expect(r.translations.a).toEqual({ text: "MI TEXTO", sourceHash: noteHash("nota a") });
    expect(state.translations.find((t) => t.finding_id === "a")?.text).toBe("MI TEXTO");
    expect(state.translations.find((t) => t.finding_id === "b")).toMatchObject({ origin: "deepl", text: "EN:nota b" });
  });

  it("syncGlossary falla pero translate funciona → se guarda origin deepl, dirty y id viejo intactos", async () => {
    const { db, state } = fakeDb({ glossary: [term], setting: { key: "deepl_glossary", value: { id: "viejo", dirty: true }, updated_at: "t1" } });
    const tr = translatorMock({ syncGlossary: vi.fn(async () => { throw new Error("glosario caído"); }) });
    const r = await ensureTranslations("i1", [finding("b", "nota")], { db, translator: tr, now });
    expect(tr.translate).toHaveBeenCalledWith(["nota"], null);
    expect(state.translations[0]).toMatchObject({ origin: "deepl", text: "EN:nota" });
    expect(state.setting?.value).toEqual({ id: "viejo", dirty: true });
    expect(r.untranslatedCount).toBe(0);
  });

  it("DeepL falla con diccionario cubriendo algunas → se guardan las del diccionario, el resto sin traducir", async () => {
    const { db, state } = fakeDb({ glossary: [phrase], setting: { key: "deepl_glossary", value: { id: null, dirty: false }, updated_at: "t1" } });
    const tr = translatorMock({ translate: vi.fn(async () => { throw new TranslatorError(456); }) });
    const r = await ensureTranslations("i1", [finding("a", "Perdida de guardapolvo"), finding("b", "otra")], { db, translator: tr, now });
    expect(state.translations.map((t) => [t.finding_id, t.origin])).toEqual([["a", "dictionary"]]);
    expect(r.untranslatedCount).toBe(1);
    expect(Object.keys(r.translations)).toEqual(["a"]);
  });

  it("timeout de fetch (AbortError) → TranslatorError, el reporte sigue con el texto sin traducir", async () => {
    const { db, state } = fakeDb({ glossary: [], setting: { key: "deepl_glossary", value: { id: null, dirty: false }, updated_at: "t1" } });
    const abort = Object.assign(new Error("timeout"), { name: "AbortError" });
    const real = createDeepL("k:fx", (async () => { throw abort; }) as unknown as typeof fetch);
    await expect(real.translate(["x"], null)).rejects.toBeInstanceOf(TranslatorError);
    const r = await ensureTranslations("i1", [finding("a", "nota")], { db, translator: real, now });
    expect(r.untranslatedCount).toBe(1);
    expect(state.translations).toEqual([]);
  });

  it("dos traducciones simultáneas (otras inspecciones) comparten una sola sincronización del glosario", async () => {
    const { db } = fakeDb({ glossary: [term], setting: { key: "deepl_glossary", value: { id: "viejo", dirty: true }, updated_at: "t1" } });
    let finish!: (id: string) => void;
    const tr = translatorMock({ syncGlossary: vi.fn(() => new Promise<string>((r) => (finish = r))) });
    const a = ensureTranslations("i1", [finding("a", "nota a")], { db, translator: tr, now });
    const b = ensureTranslations("i2", [finding("b", "nota b")], { db, translator: tr, now });
    await new Promise((r) => setTimeout(r, 10));
    finish("gnew");
    await Promise.all([a, b]);
    expect(tr.syncGlossary).toHaveBeenCalledTimes(1);
    expect(tr.translate).toHaveBeenNthCalledWith(1, ["nota a"], "gnew");
    expect(tr.translate).toHaveBeenNthCalledWith(2, ["nota b"], "gnew");
    // Terminada, la siguiente vuelve a consultar el estado (ya limpio: no sincroniza).
    await ensureTranslations("i3", [finding("c", "nota c")], { db, translator: tr, now });
    expect(tr.syncGlossary).toHaveBeenCalledTimes(1);
  });

  it("plazo total del paso de DeepL (~12 s): vencido, sale sin traducir y nunca falla", async () => {
    expect(MACHINE_DEADLINE_MS).toBe(12_000);
    const { db, state } = fakeDb({ glossary: [phrase], setting: { key: "deepl_glossary", value: { id: null, dirty: false }, updated_at: "t1" } });
    const tr = translatorMock({ translate: vi.fn(() => new Promise<string[]>(() => {})) });
    const started = Date.now();
    const r = await ensureTranslations("i1", [finding("a", "Perdida de guardapolvo"), finding("b", "otra")], {
      db, translator: tr, now, machineDeadlineMs: 20,
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(r.untranslatedCount).toBe(1);
    expect(Object.keys(r.translations)).toEqual(["a"]);
    expect(state.translations.map((t) => t.origin)).toEqual(["dictionary"]);
  });

  it("DeepL responde después del plazo: esta llamada sale sin traducir y lo que llega se guarda para la próxima", async () => {
    const { db, state } = fakeDb({
      glossary: [], setting: { key: "deepl_glossary", value: { id: null, dirty: false }, updated_at: "t1" },
      findings: [{ id: "b", notes: "otra" }],
    });
    const tr = translatorMock({
      translate: vi.fn((t: string[]) => new Promise<string[]>((res) => setTimeout(() => res(t.map((x) => `EN:${x}`)), 60))),
    });
    const r = await ensureTranslations("i1", [finding("b", "otra")], { db, translator: tr, now, machineDeadlineMs: 20 });
    expect(r).toEqual({ translations: {}, untranslatedCount: 1 });
    await new Promise((res) => setTimeout(res, 120));
    // El resultado devuelto no cambia por detrás; la fila sí queda en BD.
    expect(r.translations).toEqual({});
    expect(state.translations).toMatchObject([{ finding_id: "b", origin: "deepl", text: "EN:otra", source_hash: noteHash("otra") }]);
  });

  describe("guardado tardío de DeepL: no pisa lo que cambió mientras tanto", () => {
    const setting: Setting = { key: "deepl_glossary", value: { id: null, dirty: false }, updated_at: "t1" };
    const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
    /** Traductor que entrega cuando la prueba lo diga (después del plazo de 20 ms). */
    function lateTranslator() {
      let deliver!: () => void;
      const tr = translatorMock({
        translate: vi.fn((texts: string[]) => new Promise<string[]>((res) => (deliver = () => res(texts.map((t) => `EN:${t}`))))),
      });
      return { tr, deliver: () => deliver() };
    }

    it("una traducción manual guardada durante la espera sobrevive", async () => {
      const { db, state } = fakeDb({ glossary: [], setting, findings: [{ id: "b", notes: "otra" }] });
      const { tr, deliver } = lateTranslator();
      const r = await ensureTranslations("i1", [finding("b", "otra")], { db, translator: tr, now, machineDeadlineMs: 20 });
      expect(r.untranslatedCount).toBe(1);
      const manual = { finding_id: "b", language: "en", source_hash: noteHash("otra"), text: "MANUAL", origin: "manual" };
      state.translations.push(manual);
      deliver();
      await tick(30);
      expect(state.translations).toEqual([manual]);
      expect(state.upserts).toEqual([]);
    });

    it("comentario editado durante la espera: el texto tardío (de la versión anterior) no se escribe", async () => {
      const { db, state } = fakeDb({ glossary: [], setting, findings: [{ id: "b", notes: "otra" }] });
      const { tr, deliver } = lateTranslator();
      await ensureTranslations("i1", [finding("b", "otra")], { db, translator: tr, now, machineDeadlineMs: 20 });
      state.findings[0]!.notes = "otra, ya corregida";
      deliver();
      await tick(30);
      expect(state.translations).toEqual([]);
      expect(state.upserts).toEqual([]);
    });

    it("en un lote: solo se escribe lo que sigue pendiente; una fila ya vigente, una manual o un comentario borrado no se tocan", async () => {
      const stale = { finding_id: "a", language: "en", source_hash: "viejo", text: "OLD", origin: "deepl" };
      const { db, state } = fakeDb({
        glossary: [], setting, translations: [stale],
        findings: [{ id: "a", notes: "nota a" }, { id: "b", notes: "nota b" }, { id: "c", notes: "nota c" }, { id: "d", notes: "nota d" }],
      });
      const { tr, deliver } = lateTranslator();
      await ensureTranslations("i1", [finding("a", "nota a"), finding("b", "nota b"), finding("c", "nota c"), finding("d", "nota d")], {
        db, translator: tr, now, machineDeadlineMs: 20,
      });
      // Mientras DeepL tarda: b ya tiene traducción vigente por otra vía, c una manual (de un comentario viejo) y
      // el comentario de d se borró.
      const fresh = { finding_id: "b", language: "en", source_hash: noteHash("nota b"), text: "B por otra vía", origin: "deepl" };
      const manual = { finding_id: "c", language: "en", source_hash: "viejo", text: "C MANUAL", origin: "manual" };
      state.translations.push(fresh, manual);
      state.findings[3]!.notes = null;
      deliver();
      await tick(30);
      // a (fila vieja de DeepL, comentario igual) sí se reemplaza.
      expect(state.upserts).toHaveLength(1);
      expect(state.upserts[0]!.map((r) => r.finding_id)).toEqual(["a"]);
      expect(state.translations).toEqual([
        { finding_id: "a", language: "en", source_hash: noteHash("nota a"), text: "EN:nota a", origin: "deepl", updated_at: now.toISOString() },
        fresh,
        manual,
      ]);
    });

    it("si la relectura falla, no escribe nada y lo registra", async () => {
      const { db, state } = fakeDb({ glossary: [], setting, findings: [{ id: "b", notes: "otra" }] });
      const broken = {
        from: (t: string) =>
          t === "findings"
            ? { select: () => ({ in: async () => ({ data: null, error: { message: "red caída" } }) }) }
            : (db as unknown as { from: (t: string) => unknown }).from(t),
      } as unknown as SupabaseClient<Database>;
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const { tr, deliver } = lateTranslator();
        await ensureTranslations("i1", [finding("b", "otra")], { db: broken, translator: tr, now, machineDeadlineMs: 20 });
        deliver();
        await tick(30);
        expect(state.upserts).toEqual([]);
        expect(logged.mock.calls.some(([l]) => String(l).includes("reports.translation_late_save_failed"))).toBe(true);
      } finally {
        logged.mockRestore();
      }
    });
  });

  it("frases duplicadas (con y sin acentos): gana la editada más recientemente", async () => {
    const { db } = fakeDb({
      glossary: [
        { source_es: "Perdida de guardapolvo", target_en: "Old text", kind: "phrase", updated_at: "2026-12-01T00:00:00Z" },
        { source_es: "Pérdida de guardapolvo", target_en: "Dust boot missing", kind: "phrase", updated_at: "2026-12-10T00:00:00Z" },
      ],
    });
    const r = await ensureTranslations("i1", [finding("a", "perdida de guardapolvo")], { db, translator: null, now });
    expect(r.translations.a?.text).toBe("Dust boot missing");
  });

  it("mismo texto en dos daños sin translator → cuenta dos sin traducir; con translator se traduce una vez", async () => {
    const a = fakeDb({ glossary: [] });
    const none = await ensureTranslations("i1", [finding("a", "Grieta"), finding("b", "Grieta")], { db: a.db, translator: null, now });
    expect(none.untranslatedCount).toBe(2);
    const b = fakeDb({ glossary: [], setting: { key: "deepl_glossary", value: { id: null, dirty: false }, updated_at: "t1" } });
    const tr = translatorMock();
    await ensureTranslations("i1", [finding("a", "Grieta"), finding("b", "Grieta")], { db: b.db, translator: tr, now });
    expect(tr.translate).toHaveBeenCalledTimes(1);
    expect(tr.translate).toHaveBeenCalledWith(["Grieta"], null);
  });
});
