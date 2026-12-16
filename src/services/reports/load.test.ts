import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import { reportHash } from "@/lib/reports/hash";
import { FINDING_SELECT, loadReportRaw } from "./load";

type Call = { table: string; method: string; args: unknown[] };

/**
 * Cliente falso: cada tabla devuelve lo que se le dé (la forma de PostgREST); registra filtros y llamadas. En una
 * lista, `eq` filtra solo por columnas que las filas tienen (las demás se ignoran).
 */
function fakeDb(data: Record<string, unknown>) {
  const calls: Call[] = [];
  const db = {
    from(table: string) {
      const eqs: [string, unknown][] = [];
      let select = "";
      const result = () => {
        // Las palas fotografiadas se piden a `inspections` con embebidos de `captures` (otra consulta a la tabla).
        const d = table === "inspections" && select.includes("blade_captures") ? data.inspection_blades : data[table];
        const rows = Array.isArray(d)
          ? d.filter((r: Record<string, unknown>) => eqs.every(([c, v]) => !(c in r) || r[c] === v))
          : d;
        return { data: rows === undefined ? null : structuredClone(rows), error: null };
      };
      const b: Record<string, unknown> = {};
      for (const method of ["select", "eq", "in", "ilike", "order", "limit"]) {
        b[method] = (...args: unknown[]) => {
          calls.push({ table, method, args });
          if (method === "eq") eqs.push([args[0] as string, args[1]]);
          if (method === "select") select = String(args[0]);
          return b;
        };
      }
      b.maybeSingle = async () => {
        const r = result();
        return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: null };
      };
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej);
      return b;
    },
  };
  return { db: db as unknown as SupabaseClient<Database>, calls };
}

const inspection = {
  id: "i1", project_id: "p1", asset_id: "a1", kind: "wind_blade", status: "approved", deleting_at: null,
  inspected_at: "2026-12-05T15:00:00Z", created_at: "2026-12-01T00:00:00Z", pilot_name: "Ana",
  drone_model: " dji matrice 4e ", blade_length_m: 58.7, updated_at: "2026-12-06T00:00:00Z",
  asset_lat: 16.1, asset_lon: -94.1, method: null as string | null,
};

/** Respuesta de PostgREST a la consulta de palas fotografiadas: un alias por pala con 0 o 1 foto. */
const blades = (list: ("A" | "B" | "C")[]) =>
  Object.fromEntries((["A", "B", "C"] as const).map((b) => [b.toLowerCase(), list.includes(b) ? [{ blade_captures: { blade: b } }] : []]));

const base = () => ({
  inspections: inspection,
  assets: { name: "45", code: "WTG-45", lat: null, lon: null, site_id: "s1" },
  sites: { name: "Zopiloapan" },
  wind_turbine_specs: { manufacturer: "Gamesa", model: "G114", blade_length_m: 56 },
  drone_models: [{
    name: "DJI Matrice 4E", manufacturer: "DJI", sensor: "CMOS", resolution_mp: 20, aperture: "f/2.8",
    shutter: "Mecánico", focal: null, notes_es: null, notes_en: null,
  }],
  // Palas fotografiadas (una foto como mucho por pala): A (con daños en otra parte del base) y C.
  inspection_blades: blades(["A", "C"]),
  mosaics: [
    { id: "m2", kind: "blade_strip", spectrum: "rgb", blade: "A", face: "PS", format: "image", path: "o/m2.jpg", width_px: 200, height_px: 4000, root_row_px: 10, tip_row_px: 3990, root_at_top: true, mm_per_px: 5, updated_at: "2026-12-02T00:00:00Z" },
    { id: "m1", kind: "blade_strip", spectrum: "thermal", blade: "B", face: "LE", format: "dzi", path: "o/m1.dzi", width_px: 100, height_px: 9000, root_row_px: null, tip_row_px: null, root_at_top: null, mm_per_px: null, updated_at: "2026-12-02T00:00:00Z" },
  ],
  findings: [
    {
      id: "f2", capture_id: "c1", mosaic_id: null, severity: 4, width_mm: 12.5, length_mm: null, radius_m: 30, radius_start_m: 28.4, radius_end_m: 31.6,
      region: { type: "box", points: [[0.1, 0.2], [0.3, 0.4]] }, notes: "Grieta", updated_at: "2026-12-03T00:00:00Z",
      finding_types: { label_es: "Fisura", label_en: "Crack" },
      captures: { preview_path: "o/c1/preview.jpg", original_path: "o/c1/original.jpg", width_px: 4000, height_px: 3000, blade_captures: { blade: "C", face: "TE" } },
    },
    {
      id: "f1", capture_id: null, mosaic_id: "m1", severity: 2, width_mm: null, length_mm: null, radius_m: null,
      region: { type: "polygon", points: [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]] }, notes: null, updated_at: "2026-12-03T00:00:00Z",
      finding_types: [{ label_es: "Erosión", label_en: "Erosion" }],
      captures: null,
    },
    {
      id: "f3", capture_id: "c9", mosaic_id: null, severity: 1, width_mm: null, length_mm: null, radius_m: null,
      region: { nope: true }, notes: null, updated_at: "2026-12-03T00:00:00Z",
      finding_types: null,
      captures: { preview_path: null, original_path: "o/c9/original.jpg", width_px: 10, height_px: 10, blade_captures: null },
    },
  ],
});

describe("FINDING_SELECT", () => {
  it("selecciona el radio de inicio y de fin", () => {
    expect(FINDING_SELECT).toContain("radius_start_m");
    expect(FINDING_SELECT).toContain("radius_end_m");
  });
});

describe("loadReportRaw", () => {
  it("arma ReportRaw: parque, máquina, ficha, dron (sin mayúsculas), daños ordenados y mosaicos RGB", async () => {
    const { db, calls } = fakeDb(base());
    const raw = await loadReportRaw(db, "i1");
    expect(raw).not.toBeNull();
    expect(raw!.inspection).toEqual({
      id: "i1", projectId: "p1", inspectedAt: "2026-12-05T15:00:00Z", pilotName: "Ana",
      droneModel: " dji matrice 4e ", bladeLengthM: 58.7, method: null,
    });
    expect(raw!.park).toEqual({ name: "Zopiloapan" });
    // Sin coordenadas en el activo: las de la inspección.
    expect(raw!.turbine).toEqual({ name: "45", code: "WTG-45", lat: 16.1, lon: -94.1, manufacturer: "Gamesa", model: "G114", bladeLengthM: 56 });
    expect(raw!.drone).toEqual({
      name: "DJI Matrice 4E", manufacturer: "DJI", sensor: "CMOS", resolutionMp: 20, aperture: "f/2.8",
      shutter: "Mecánico", focal: null, notesEs: null, notesEn: null,
    });
    expect(calls).toContainEqual({ table: "drone_models", method: "eq", args: ["name_key", "matrice 4e"] });
    expect(calls).toContainEqual({ table: "findings", method: "eq", args: ["status", "confirmed"] });

    expect(raw!.findings.map((f) => f.id)).toEqual(["f1", "f2", "f3"]);
    const [f1, f2, f3] = raw!.findings;
    expect(f2).toEqual({
      id: "f2", captureId: "c1", mosaicId: null, typeLabelEs: "Fisura", typeLabelEn: "Crack", severity: 4,
      widthMm: 12.5, lengthMm: null, radiusM: 30, radiusStartM: 28.4, radiusEndM: 31.6, region: { type: "box", points: [[0.1, 0.2], [0.3, 0.4]] },
      notes: "Grieta", blade: "C", face: "TE",
      capture: { previewPath: "o/c1/preview.jpg", originalPath: "o/c1/original.jpg", widthPx: 4000, heightPx: 3000 },
    });
    // Daño sin inicio/fin guardados: no los inventa.
    expect(f1!.radiusStartM ?? null).toBeNull();
    expect(f1!.radiusEndM ?? null).toBeNull();
    // Daño sobre reconstrucción: pala y cara del mosaico (aunque sea térmico); sin captura.
    expect(f1).toMatchObject({ blade: "B", face: "LE", capture: null, mosaicId: "m1", typeLabelEn: "Erosion" });
    // Región inválida → null; sin blade_captures → pala/cara null.
    expect(f3).toMatchObject({ region: null, blade: null, face: null, typeLabelEs: "", capture: { previewPath: null } });

    expect(raw!.mosaics).toEqual([{
      id: "m2", blade: "A", face: "PS", format: "image", path: "o/m2.jpg", widthPx: 200, heightPx: 4000,
      rootRowPx: 10, tipRowPx: 3990, rootAtTop: true, mmPerPx: 5, updatedAt: "2026-12-02T00:00:00Z",
    }]);
    expect(raw!.translations).toEqual({});
    // Palas fotografiadas de la inspección, sin repetir y en orden.
    expect(raw!.capturedBlades).toEqual(["A", "C"]);
  });

  it("palas fotografiadas: una sola consulta desde la inspección por sus capturas, una foto como mucho por pala", async () => {
    const { db, calls } = fakeDb(base());
    await loadReportRaw(db, "i1");
    // Nada desde blade_captures (sin índice por pala): se parte de captures por inspection_id.
    expect(calls.some((c) => c.table === "blade_captures" || c.table === "captures")).toBe(false);
    const bladeSelect = calls
      .filter((c) => c.table === "inspections" && c.method === "select")
      .map((c) => String(c.args[0]))
      .find((s) => s.includes("blade_captures"));
    expect(bladeSelect).toBe(
      "a:captures!captures_inspection_id_fkey(blade_captures!inner(blade)), " +
        "b:captures!captures_inspection_id_fkey(blade_captures!inner(blade)), " +
        "c:captures!captures_inspection_id_fkey(blade_captures!inner(blade))",
    );
    for (const b of ["A", "B", "C"]) {
      const alias = b.toLowerCase();
      expect(calls).toContainEqual({ table: "inspections", method: "eq", args: [`${alias}.blade_captures.blade`, b] });
      expect(calls).toContainEqual({ table: "inspections", method: "limit", args: [1, { referencedTable: alias }] });
    }
    expect(calls.filter((c) => c.table === "inspections" && c.method === "eq" && c.args[0] === "id")).toHaveLength(2);
  });

  it("palas fotografiadas: embebido como objeto o como lista, y una pala sin fotos", async () => {
    const asList = { a: [{ blade_captures: [{ blade: "A" }] }], b: [{ blade_captures: { blade: "B" } }], c: [] };
    expect((await loadReportRaw(fakeDb({ ...base(), inspection_blades: asList }).db, "i1"))!.capturedBlades).toEqual(["A", "B"]);
    expect((await loadReportRaw(fakeDb({ ...base(), inspection_blades: null }).db, "i1"))!.capturedBlades).toEqual([]);
  });

  it("pala fotografiada: entra en la huella (una pala limpia nueva cambia el reporte)", async () => {
    const none = await loadReportRaw(fakeDb({ ...base(), inspection_blades: blades([]) }).db, "i1");
    expect(none!.capturedBlades).toEqual([]);
    const withB = await loadReportRaw(fakeDb({ ...base(), inspection_blades: blades(["B"]) }).db, "i1");
    expect(withB!.capturedBlades).toEqual(["B"]);
    expect(reportHash(withB!, "es", 0)).not.toBe(reportHash(none!, "es", 0));
  });

  it("lee el método de la inspección (Single Stop, Standard o null) y entra en la huella", async () => {
    const { db, calls } = fakeDb(base());
    await loadReportRaw(db, "i1");
    const mainSelect = calls
      .filter((c) => c.table === "inspections" && c.method === "select")
      .map((c) => String(c.args[0]))
      .find((s) => !s.includes("blade_captures"));
    expect(mainSelect?.split(", ")).toContain("method");
    const ofMethod = (method: string | null) => loadReportRaw(fakeDb({ ...base(), inspections: { ...inspection, method } }).db, "i1");
    const ss = await ofMethod("single_stop");
    const std = await ofMethod("standard");
    expect(ss!.inspection.method).toBe("single_stop");
    expect(std!.inspection.method).toBe("standard");
    expect((await ofMethod(null))!.inspection.method).toBeNull();
    expect(reportHash(ss!, "es", 0)).not.toBe(reportHash(std!, "es", 0));
  });

  it("inspección no aprobada, en borrado, que no es de palas o inexistente → null", async () => {
    expect(await loadReportRaw(fakeDb({ ...base(), inspections: { ...inspection, kind: "solar" } }).db, "i1")).toBeNull();
    expect(await loadReportRaw(fakeDb({ ...base(), inspections: { ...inspection, kind: "transmission" } }).db, "i1")).toBeNull();
    expect(await loadReportRaw(fakeDb({ ...base(), inspections: { ...inspection, status: "in_review" } }).db, "i1")).toBeNull();
    expect(await loadReportRaw(fakeDb({ ...base(), inspections: { ...inspection, deleting_at: "2026-12-07T00:00:00Z" } }).db, "i1")).toBeNull();
    expect(await loadReportRaw(fakeDb({ ...base(), inspections: null }).db, "i1")).toBeNull();
  });

  it("sin fecha de inspección usa created_at; dron fuera del catálogo → solo el nombre; sin dron → null", async () => {
    const r1 = await loadReportRaw(fakeDb({ ...base(), inspections: { ...inspection, inspected_at: null }, drone_models: [] }).db, "i1");
    expect(r1!.inspection.inspectedAt).toBe("2026-12-01T00:00:00Z");
    expect(r1!.drone).toEqual({
      name: "dji matrice 4e", manufacturer: null, sensor: null, resolutionMp: null, aperture: null, shutter: null,
      focal: null, notesEs: null, notesEn: null,
    });
    const { db, calls } = fakeDb({ ...base(), inspections: { ...inspection, drone_model: "  " } });
    expect((await loadReportRaw(db, "i1"))!.drone).toBeNull();
    expect(calls.some((c) => c.table === "drone_models")).toBe(false);
  });

  it("la huella ignora updated_at del daño y de la inspección («Marcar como revisado»); sí cambia con las notas o el mosaico", async () => {
    const hashOf = async (data: ReturnType<typeof base>) => reportHash((await loadReportRaw(fakeDb(data).db, "i1"))!, "es", 0);
    const before = await hashOf(base());

    const touched = base();
    touched.inspections = { ...inspection, updated_at: "2026-12-20T00:00:00Z" };
    // «Marcar como revisado» del cliente: client_reviewed_at y updated_at del daño.
    for (const f of touched.findings) Object.assign(f, { updated_at: "2026-12-20T00:00:00Z", client_reviewed_at: "2026-12-20T00:00:00Z" });
    expect(await hashOf(touched)).toBe(before);

    const edited = base();
    edited.findings[0]!.notes = "Grieta mayor";
    expect(await hashOf(edited)).not.toBe(before);

    // El mosaico sí: el modelo elige la tira más reciente por su updated_at.
    const remade = base();
    remade.mosaics[0]!.updated_at = "2026-12-20T00:00:00Z";
    expect(await hashOf(remade)).not.toBe(before);
  });

  it("busca el dron por name_key sin tratar comodines como patrón", async () => {
    const { db, calls } = fakeDb({ ...base(), inspections: { ...inspection, drone_model: "M_4%E\\" } });
    await loadReportRaw(db, "i1");
    expect(calls).toContainEqual({ table: "drone_models", method: "eq", args: ["name_key", "m_4%e\\"] });
    expect(calls.some((c) => c.table === "drone_models" && c.method === "ilike")).toBe(false);
  });
});
