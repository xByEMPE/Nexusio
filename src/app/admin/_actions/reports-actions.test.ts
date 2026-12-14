import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ requireStaffAction: vi.fn(), createSessionClient: vi.fn() }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/inspections/admin-action", () => ({
  requireStaffAction: m.requireStaffAction,
  fail: (message: string) => ({ ok: false, message }),
  dbErrorMessage: (_e: unknown, fallback: string) => fallback,
}));
vi.mock("@/services/supabase/server", () => ({ createSessionClient: m.createSessionClient }));

import { saveManualTranslation } from "./reports";

type Row = Record<string, unknown>;
const FINDING = "6f1b8c1e-2b8e-4a53-9d5d-5b1d2f6f7a10";

/** Cliente de sesión falso: filtros eq/ilike sobre tablas en memoria; insert del glosario con su índice único. */
function fakeSession(init: { findings: Row[]; glossary?: Row[] }) {
  const tables: { findings: Row[]; finding_translations: Row[]; translation_glossary: Row[] } = {
    findings: init.findings,
    finding_translations: [],
    translation_glossary: [...(init.glossary ?? [])],
  };
  // ilike con el patrón escapado (\% \_ \\ literales): igualdad sin distinguir mayúsculas.
  const like = (pattern: string) => (value: string) => value.toLowerCase() === pattern.replace(/\\([\\%_])/g, "$1").toLowerCase();
  const client = {
    from(table: string) {
      const rows = (tables as Record<string, Row[]>)[table]!;
      const filters: ((r: Row) => boolean)[] = [];
      const b = {
        select: () => b,
        eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
        ilike: (c: string, v: string) => (filters.push((r) => like(v)(String(r[c]))), b),
        limit: () => b,
        maybeSingle: async () => ({ data: rows.find((r) => filters.every((f) => f(r))) ?? null, error: null }),
        upsert: async (row: Row) => {
          tables.finding_translations.push(row);
          return { error: null };
        },
        insert: async (row: Row) => {
          const dup = rows.some((r) => r.kind === row.kind && String(r.source_es).toLowerCase() === String(row.source_es).toLowerCase());
          if (dup) return { error: { code: "23505", message: "duplicate key" } };
          rows.push(row);
          return { error: null };
        },
      };
      return b;
    },
  };
  return { client, tables };
}

const finding = (status: string): Row => ({
  id: FINDING, notes: "Pérdida de guardapolvo", status, inspection_id: "i1", project_id: "p1",
});

beforeEach(() => {
  vi.clearAllMocks();
  m.requireStaffAction.mockResolvedValue({ viewer: { user: { id: "u1" } } });
});

describe("saveManualTranslation", () => {
  it("solo daños confirmados (los que salen en el reporte): un daño detectado no se traduce", async () => {
    const s = fakeSession({ findings: [finding("detected")] });
    m.createSessionClient.mockResolvedValue(s.client);
    const r = await saveManualTranslation({ findingId: FINDING, text: "Dust boot missing", addToDictionary: false });
    expect(r).toMatchObject({ ok: false });
    expect(s.tables.finding_translations).toEqual([]);
  });

  it("daño confirmado: guarda la traducción manual con la huella del comentario", async () => {
    const s = fakeSession({ findings: [finding("confirmed")] });
    m.createSessionClient.mockResolvedValue(s.client);
    const r = await saveManualTranslation({ findingId: FINDING, text: "Dust boot missing", addToDictionary: false });
    expect(r).toEqual({ ok: true });
    expect(s.tables.finding_translations).toMatchObject([{ finding_id: FINDING, origin: "manual", text: "Dust boot missing" }]);
  });

  it("al diccionario: frase nueva se agrega sin aviso", async () => {
    const s = fakeSession({ findings: [finding("confirmed")] });
    m.createSessionClient.mockResolvedValue(s.client);
    const r = await saveManualTranslation({ findingId: FINDING, text: "Dust boot missing", addToDictionary: true });
    expect(r).toEqual({ ok: true });
    expect(s.tables.translation_glossary).toMatchObject([{ source_es: "Pérdida de guardapolvo", target_en: "Dust boot missing", kind: "phrase" }]);
  });

  it("al diccionario: la frase ya estaba con la misma traducción → sin aviso", async () => {
    const s = fakeSession({
      findings: [finding("confirmed")],
      glossary: [{ source_es: "pérdida de guardapolvo", target_en: "Dust boot missing", kind: "phrase" }],
    });
    m.createSessionClient.mockResolvedValue(s.client);
    const r = await saveManualTranslation({ findingId: FINDING, text: "Dust boot missing", addToDictionary: true });
    expect(r).toEqual({ ok: true });
  });

  it("al diccionario: la frase ya estaba con OTRA traducción → aviso y el diccionario no cambia", async () => {
    const s = fakeSession({
      findings: [finding("confirmed")],
      glossary: [{ source_es: "PÉRDIDA DE GUARDAPOLVO", target_en: "Missing dust boot", kind: "phrase" }],
    });
    m.createSessionClient.mockResolvedValue(s.client);
    const r = await saveManualTranslation({ findingId: FINDING, text: "Dust boot missing", addToDictionary: true });
    expect(r).toEqual({ ok: true, message: "El diccionario ya tenía esa frase con otra traducción; no se cambió." });
    expect(s.tables.translation_glossary).toHaveLength(1);
    expect(s.tables.translation_glossary[0]!.target_en).toBe("Missing dust boot");
    // La traducción del daño sí se guardó.
    expect(s.tables.finding_translations).toHaveLength(1);
  });
});
