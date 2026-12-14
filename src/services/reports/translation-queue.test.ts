import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import { noteHash } from "@/lib/reports/hash";
import { numberDamages } from "@/lib/reports/model";
import { toRawFindings } from "./load";
import { loadTranslationQueue, TRANSLATION_FINDINGS_CAP } from "./translation-queue";

type Call = { table: string; method: string; args: unknown[] };
type Row = Record<string, unknown>;

/**
 * Cliente falso: cada tabla devuelve sus filas (la forma de PostgREST); registra filtros y llamadas. `eq`, `in` e
 * `is` filtran solo por columnas que las filas tienen (las de tablas embebidas se ignoran); `order` y `range` se
 * aplican como en PostgREST.
 */
function fakeDb(data: Record<string, Row[]>, opts: { maxRows?: number } = {}) {
  const calls: Call[] = [];
  const db = {
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      const orders: { col: string; asc: boolean }[] = [];
      let range: [number, number] | null = null;
      let limit: number | null = null;
      let wantsCount = false;
      const result = () => {
        const rows = (data[table] ?? []).filter((r) => filters.every((f) => f(r)));
        rows.sort((a, b) => {
          for (const { col, asc } of orders) {
            if (!(col in a) || !(col in b) || a[col] === b[col]) continue;
            if (a[col] === null) return 1;
            if (b[col] === null) return -1;
            return (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1);
          }
          return 0;
        });
        let out = range ? rows.slice(range[0], range[1] + 1) : rows;
        if (limit !== null) out = out.slice(0, limit);
        // `max_rows` de PostgREST: ninguna respuesta pasa de ahí, aunque se pida más.
        if (opts.maxRows !== undefined) out = out.slice(0, opts.maxRows);
        return { data: structuredClone(out), error: null, count: wantsCount ? rows.length : null };
      };
      const b: Record<string, unknown> = {};
      for (const method of ["select", "eq", "in", "is", "order", "limit", "range"]) {
        b[method] = (...args: unknown[]) => {
          calls.push({ table, method, args });
          const col = args[0] as string;
          if (method === "eq" || method === "is") filters.push((r) => !(col in r) || r[col] === args[1]);
          if (method === "in") filters.push((r) => !(col in r) || (args[1] as unknown[]).includes(r[col]));
          if (method === "order") orders.push({ col, asc: (args[1] as { ascending?: boolean } | undefined)?.ascending !== false });
          if (method === "range") range = [args[0] as number, args[1] as number];
          if (method === "limit" && !args[1]) limit = args[0] as number;
          if (method === "select" && (args[1] as { count?: string } | undefined)?.count === "exact") wantsCount = true;
          return b;
        };
      }
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej);
      return b;
    },
  };
  return { db: db as unknown as SupabaseClient<Database>, calls };
}

const inspection = (id: string, p: { project: [string, string]; turbine: string; park?: string; approvedAt?: string; status?: string }) => ({
  id,
  project_id: p.project[0],
  kind: "wind_blade",
  status: p.status ?? "approved",
  deleting_at: null,
  approved_at: p.approvedAt ?? "2026-12-10T00:00:00Z",
  projects: { name: p.project[1] },
  assets: { name: p.turbine, code: null, sites: { name: p.park ?? "Zopiloapan" } },
});

type FindingInput = {
  id: string;
  inspection: string;
  severity?: number;
  radius?: number | null;
  notes?: string | null;
  blade?: "A" | "B" | "C";
  face?: "LE" | "TE" | "PS" | "SS";
  mosaic?: { id: string; blade: string; face: string };
  translation?: { source_hash: string; text: string; origin: string };
  status?: string;
};

const finding = (f: FindingInput) => ({
  id: f.id,
  inspection_id: f.inspection,
  status: f.status ?? "confirmed",
  capture_id: f.mosaic ? null : `c-${f.id}`,
  mosaic_id: f.mosaic?.id ?? null,
  severity: f.severity ?? 3,
  width_mm: null,
  length_mm: null,
  radius_m: f.radius ?? null,
  region: { type: "box", points: [[0.1, 0.1], [0.2, 0.2]] },
  notes: f.notes ?? null,
  finding_types: { label_es: "Fisura", label_en: "Crack" },
  captures: f.mosaic
    ? null
    : { preview_path: null, original_path: "o.jpg", width_px: 10, height_px: 10, blade_captures: { blade: f.blade ?? "A", face: f.face ?? "PS" } },
  mosaic: f.mosaic ?? null,
  finding_translations: f.translation ? [f.translation] : [],
});

const P1: [string, string] = ["p1", "Beta"];
const P2: [string, string] = ["p2", "Alfa"];

const base = () => ({
  inspections: [
    inspection("i1", { project: P1, turbine: "45", approvedAt: "2026-12-12T00:00:00Z" }),
    inspection("i2", { project: P2, turbine: "7", park: "La Venta" }),
    inspection("i3", { project: P1, turbine: "9" }),
    // No aprobada: fuera de la cola.
    inspection("i9", { project: P1, turbine: "1", status: "in_review" }),
  ],
  findings: [
    // Pala A de i1: el daño sin comentario (Nº 2) queda entre dos con comentario.
    finding({ id: "f1", inspection: "i1", severity: 5, notes: "Grieta profunda  ", translation: { source_hash: noteHash("Grieta profunda"), text: "Deep crack", origin: "dictionary" } }),
    finding({ id: "f2", inspection: "i1", severity: 4, notes: null }),
    finding({ id: "f3", inspection: "i1", severity: 3, notes: "Erosión", translation: { source_hash: noteHash("Erosión previa"), text: "Old", origin: "manual" } }),
    finding({ id: "f4", inspection: "i1", severity: 2, notes: "   " }),
    // Daño sobre reconstrucción: pala y cara del mosaico.
    finding({ id: "f5", inspection: "i1", severity: 1, notes: "Impacto", mosaic: { id: "m1", blade: "B", face: "SS" } }),
    finding({ id: "g1", inspection: "i2", severity: 3, notes: "Suciedad", blade: "C", face: "LE" }),
    finding({ id: "h1", inspection: "i3", severity: 3, notes: "Pintura", blade: "A", face: "TE" }),
    // No confirmado y de una inspección no aprobada: fuera.
    finding({ id: "f6", inspection: "i1", severity: 5, notes: "Propuesta de la IA", status: "pending" }),
    finding({ id: "z1", inspection: "i9", severity: 3, notes: "No aprobada" }),
  ],
});

const all = { status: "all" as const, page: 1 };

describe("loadTranslationQueue", () => {
  it("un daño sin comentario entre dos con comentario no se lista, pero cuenta para la numeración", async () => {
    const { db } = fakeDb(base());
    const { rows } = await loadTranslationQueue(db, { ...all, inspectionId: "i1", projectId: "p1" });
    expect(rows.map((r) => [r.findingId, r.blade, r.face, r.number])).toEqual([
      ["f1", "A", "PS", 1],
      ["f3", "A", "PS", 3],
      ["f5", "B", "SS", 1],
    ]);
    expect(rows[0]).toEqual({
      findingId: "f1",
      projectId: "p1",
      projectName: "Beta",
      inspectionId: "i1",
      parkName: "Zopiloapan",
      turbineName: "45",
      blade: "A",
      face: "PS",
      number: 1,
      typeLabel: "Fisura",
      severity: 5,
      notes: "Grieta profunda",
      state: { kind: "fresh", text: "Deep crack", origin: "dictionary" },
    });
  });

  it("«pending» excluye las traducciones vigentes; «all» las muestra con su estado", async () => {
    const pending = await loadTranslationQueue(fakeDb(base()).db, { projectId: "p1", inspectionId: "i1", status: "pending", page: 1 });
    expect(pending.rows.map((r) => [r.findingId, r.state.kind])).toEqual([
      ["f3", "stale"],
      ["f5", "missing"],
    ]);
    expect(pending.total).toBe(2);
    const everything = await loadTranslationQueue(fakeDb(base()).db, { projectId: "p1", inspectionId: "i1", ...all });
    expect(everything.rows.map((r) => [r.findingId, r.state.kind])).toEqual([
      ["f1", "fresh"],
      ["f3", "stale"],
      ["f5", "missing"],
    ]);
  });

  it("ordena por proyecto, aerogenerador (9 antes que 45) y número; solo inspecciones aprobadas y daños confirmados", async () => {
    const { db, calls } = fakeDb(base());
    const { rows, total, capped } = await loadTranslationQueue(db, all);
    expect(rows.map((r) => [r.projectName, r.turbineName, r.findingId])).toEqual([
      ["Alfa", "7", "g1"],
      ["Beta", "9", "h1"],
      ["Beta", "45", "f1"],
      ["Beta", "45", "f3"],
      ["Beta", "45", "f5"],
    ]);
    expect([total, capped]).toEqual([5, false]);
    expect(calls).toContainEqual({ table: "inspections", method: "eq", args: ["kind", "wind_blade"] });
    expect(calls).toContainEqual({ table: "inspections", method: "eq", args: ["status", "approved"] });
    expect(calls).toContainEqual({ table: "inspections", method: "is", args: ["deleting_at", null] });
    expect(calls).toContainEqual({ table: "findings", method: "eq", args: ["status", "confirmed"] });
    expect(calls).toContainEqual({ table: "findings", method: "eq", args: ["finding_translations.language", "en"] });
  });

  it("el filtro de proyecto (y el de inspección) se aplica en la consulta de inspecciones", async () => {
    const { db, calls } = fakeDb(base());
    const { rows } = await loadTranslationQueue(db, { ...all, projectId: "p2" });
    expect(calls).toContainEqual({ table: "inspections", method: "eq", args: ["project_id", "p2"] });
    expect(rows.map((r) => r.findingId)).toEqual(["g1"]);
    // Los daños se piden solo de las inspecciones que quedaron.
    // (Una consulta con datos y otra, vacía, que cierra el paginado.)
    const asked = new Set(calls.filter((c) => c.table === "findings" && c.method === "in").map((c) => JSON.stringify(c.args)));
    expect([...asked]).toEqual([JSON.stringify(["inspection_id", ["i2"]])]);

    const byInspection = fakeDb(base());
    await loadTranslationQueue(byInspection.db, { ...all, projectId: "p1", inspectionId: "i3" });
    expect(byInspection.calls).toContainEqual({ table: "inspections", method: "eq", args: ["id", "i3"] });
  });

  it("la página 2 empieza en la fila 51; una página fuera de rango muestra la última", async () => {
    const many = Array.from({ length: 60 }, (_, i) => finding({ id: `g-${String(i).padStart(2, "0")}`, inspection: "i1", notes: `Nota ${i}` }));
    const data = { inspections: [inspection("i1", { project: P1, turbine: "45" })], findings: many };
    const page1 = await loadTranslationQueue(fakeDb(data).db, { ...all, page: 1 });
    expect(page1.rows).toHaveLength(50);
    expect(page1.total).toBe(60);
    const page2 = await loadTranslationQueue(fakeDb(data).db, { ...all, page: 2 });
    expect(page2.rows).toHaveLength(10);
    expect(page2.rows[0]!.number).toBe(51);
    expect(page2.rows[0]!.findingId).toBe("g-50");
    const page9 = await loadTranslationQueue(fakeDb(data).db, { ...all, page: 9 });
    expect(page9.rows.map((r) => r.findingId)).toEqual(page2.rows.map((r) => r.findingId));
  });

  const make = (insp: string, n: number) =>
    Array.from({ length: n }, (_, i) => finding({ id: `${insp}-${String(i).padStart(4, "0")}`, inspection: insp, notes: `N${i}` }));
  const insps = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      inspection(`i${i + 1}`, { project: P1, turbine: String(i + 1), approvedAt: `2026-12-${String(20 - i).padStart(2, "0")}T00:00:00Z` }),
    );
  const ranges = (calls: Call[]) => calls.filter((c) => c.table === "findings" && c.method === "range").map((c) => c.args);

  it("una sola inspección con más daños que el tope se lista completa y numerada como el reporte, sin capped", async () => {
    const n = TRANSLATION_FINDINGS_CAP + 500;
    // Dos palas, severidades variadas (el orden del número depende de la severidad).
    const rows = Array.from({ length: n }, (_, i) =>
      finding({ id: `i1-${String(i).padStart(4, "0")}`, inspection: "i1", notes: `N${i}`, blade: i % 3 === 0 ? "B" : "A", severity: (i % 5) + 1 }),
    );
    const { db } = fakeDb({ inspections: insps(1), findings: rows });
    const pages = Math.ceil(n / 50);
    const listed = [];
    let first;
    for (let page = 1; page <= pages; page++) {
      const r = await loadTranslationQueue(db, { ...all, page });
      first ??= r;
      listed.push(...r.rows);
    }
    expect([first!.total, first!.capped]).toEqual([n, false]);
    expect(listed).toHaveLength(n);
    const expected = numberDamages(toRawFindings(rows as never, []));
    expect(Object.fromEntries(listed.map((r) => [r.findingId, r.number]))).toEqual(Object.fromEntries(expected));
    for (const blade of ["A", "B"]) {
      const nums = listed.filter((r) => r.blade === blade).map((r) => r.number).sort((x, y) => x - y);
      expect(nums).toEqual(Array.from({ length: nums.length }, (_, i) => i + 1));
    }
  });

  it("con el tope dentro de la segunda inspección: la termina de leer, descarta las siguientes y marca capped; nunca numera a medias", async () => {
    const data = { inspections: insps(3), findings: [...make("i1", 1500), ...make("i2", 1000), ...make("i3", 10)] };
    const { db, calls } = fakeDb(data);
    const { total, capped, rows } = await loadTranslationQueue(db, { ...all, page: 1 });
    expect(capped).toBe("findings");
    expect(total).toBe(2500);
    expect(new Set(rows.map((r) => r.inspectionId))).toEqual(new Set(["i1"]));
    const lastPage = await loadTranslationQueue(db, { ...all, page: 50 });
    expect(lastPage.rows.at(-1)).toMatchObject({ inspectionId: "i2", number: 1000 });
    // Las tres páginas: la última trae el resto de i2 y la primera fila de i3, donde se corta.
    expect(ranges(calls).slice(0, 3)).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it("con el tope justo al terminar una inspección: la siguiente queda fuera completa y capped", async () => {
    const data = { inspections: insps(2), findings: [...make("i1", TRANSLATION_FINDINGS_CAP), ...make("i2", 5)] };
    const { total, capped, rows } = await loadTranslationQueue(fakeDb(data).db, all);
    expect([total, capped]).toEqual([TRANSLATION_FINDINGS_CAP, "findings"]);
    expect(rows.every((r) => r.inspectionId === "i1")).toBe(true);
  });

  it("justo en el tope y sin nada más por leer: no marca capped", async () => {
    const data = { inspections: insps(2), findings: [...make("i1", 1500), ...make("i2", 500)] };
    const { total, capped } = await loadTranslationQueue(fakeDb(data).db, all);
    expect([total, capped]).toEqual([TRANSLATION_FINDINGS_CAP, false]);
  });

  it("el paginado no depende de max_rows: sigue hasta una página vacía aunque las páginas lleguen cortas", async () => {
    const data = { inspections: insps(2), findings: [...make("i1", 700), ...make("i2", 650)] };
    const { db, calls } = fakeDb(data, { maxRows: 300 });
    const { total, capped } = await loadTranslationQueue(db, all);
    expect([total, capped]).toEqual([1350, false]);
    expect(ranges(calls).map((r) => r[0])).toEqual([0, 300, 600, 900, 1200, 1350]);
  });

  it("capped por inspecciones: solo si el conteo exacto supera lo recibido", async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => inspection(`i${String(i).padStart(4, "0")}`, { project: P1, turbine: String(i) }));
    const exact = fakeDb({ inspections: many(1000), findings: [] });
    expect((await loadTranslationQueue(exact.db, all)).capped).toBe(false);
    expect(exact.calls).toContainEqual({ table: "inspections", method: "select", args: [expect.any(String), { count: "exact" }] });
    const over = fakeDb({ inspections: many(1001), findings: [] });
    expect((await loadTranslationQueue(over.db, all)).capped).toBe("inspections");
    // Un max_rows menor que el límite pedido también deja inspecciones sin leer.
    const truncated = fakeDb({ inspections: many(30), findings: [] }, { maxRows: 20 });
    expect((await loadTranslationQueue(truncated.db, all)).capped).toBe("inspections");
  });

  it("capped por inspecciones y por daños a la vez: manda «findings»", async () => {
    const many = Array.from({ length: 1001 }, (_, i) =>
      inspection(`i${String(i).padStart(4, "0")}`, { project: P1, turbine: String(i), approvedAt: `2026-12-10T00:${String(Math.floor((2000 - i) / 60)).padStart(2, "0")}:00Z` }),
    );
    const findings = [...make("i0000", TRANSLATION_FINDINGS_CAP), ...make("i0001", 3)];
    expect((await loadTranslationQueue(fakeDb({ inspections: many, findings }).db, all)).capped).toBe("findings");
  });

  it("muchas inspecciones: los daños se piden por grupos de inspecciones (URL acotada)", async () => {
    const many = Array.from({ length: 150 }, (_, i) => inspection(`i${String(i).padStart(3, "0")}`, { project: P1, turbine: String(i) }));
    const findings = many.map((x) => finding({ id: `f-${x.id}`, inspection: x.id, notes: "Nota" }));
    const { db, calls } = fakeDb({ inspections: many, findings });
    const { total, capped } = await loadTranslationQueue(db, all);
    expect([total, capped]).toEqual([150, false]);
    const groups = calls.filter((c) => c.table === "findings" && c.method === "in").map((c) => (c.args[1] as string[]).length);
    // Cada grupo: una página con daños y otra vacía que cierra el paginado.
    expect(groups).toEqual([100, 100, 50, 50]);
  });

  it("sin inspecciones aprobadas: vacía y sin consultar daños", async () => {
    const { db, calls } = fakeDb({ inspections: [], findings: [] });
    expect(await loadTranslationQueue(db, { status: "pending", page: 1 })).toEqual({ rows: [], total: 0, capped: false });
    expect(calls.some((c) => c.table === "findings")).toBe(false);
  });
});
