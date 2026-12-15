import { describe, expect, test } from "vitest";
import type { Region } from "@/lib/blade";
import { captureVersion, mosaicVersion } from "@/lib/inspections/media-url";
import {
  findingTypeMatches,
  mediaUrlMaps,
  measurementsForSave,
  oneOrNull,
  orderCaptures,
  patchMeasurements,
  type SavedMeasurements,
  type ViewerCapture,
} from "./viewer-data";

const cap = (o: Partial<ViewerCapture>): ViewerCapture => ({
  id: "x",
  file_name: "f.jpg",
  spectrum: "rgb",
  blade: "A",
  face: "TE",
  radius_center_m: null,
  gsd_mm_px: null,
  gsd_confidence: null,
  width_px: 1000,
  height_px: 500,
  preview_path: null,
  thumb_path: null,
  original_path: "o",
  paired_capture_id: null,
  thermal: null,
  sequence_index: null,
  axis_image_deg: null,
  axis_view_deg: null,
  focal_px: null,
  radius_confidence: null,
  axis_confidence: null,
  ...o,
});

describe("orderCaptures", () => {
  test("caras TE, PS, LE, SS y radio descendente dentro de cada cara", () => {
    const out = orderCaptures([
      cap({ id: "ss", face: "SS", radius_center_m: 5 }),
      cap({ id: "te-lo", face: "TE", radius_center_m: 10 }),
      cap({ id: "le", face: "LE", radius_center_m: 1 }),
      cap({ id: "te-hi", face: "TE", radius_center_m: 30 }),
      cap({ id: "ps", face: "PS", radius_center_m: 2 }),
    ]);
    expect(out.map((c) => c.id)).toEqual(["te-hi", "te-lo", "ps", "le", "ss"]);
  });
  test("sin radio va después, por sequence_index; sin cara al final", () => {
    const out = orderCaptures([
      cap({ id: "noface", face: null, blade: null, sequence_index: 0 }),
      cap({ id: "b", face: "TE", sequence_index: 2 }),
      cap({ id: "a", face: "TE", sequence_index: 1 }),
      cap({ id: "r", face: "TE", radius_center_m: 3 }),
    ]);
    expect(out.map((c) => c.id)).toEqual(["r", "a", "b", "noface"]);
  });
  test("no muta la entrada", () => {
    const input = [cap({ id: "b", face: "SS" }), cap({ id: "a", face: "TE" })];
    orderCaptures(input);
    expect(input[0]!.id).toBe("b");
  });
});

describe("measurementsForSave", () => {
  const box: Region = { type: "box", points: [[0, 0], [0.5, 0.5]] };
  test("calcula con el GSD de la captura y lo devuelve como gsd_mm_px_used", () => {
    const r = measurementsForSave(box, cap({ gsd_mm_px: 2, radius_center_m: null }), null);
    expect(r.gsd_mm_px_used).toBe(2);
    expect(r.width_mm).toBe(1000);
    expect(r.length_mm).toBe(500);
    expect(r.area_mm2).toBe(500000);
  });
  test("ignora medidas enviadas por el cliente", () => {
    const sent = { width_mm: 9999, length_mm: 9999, area_mm2: 9999, radius_m: 9999, gsd_mm_px_used: 9999 };
    const r = measurementsForSave(box, cap({ gsd_mm_px: 2 }), sent);
    expect(r.width_mm).toBe(1000);
    expect(r.gsd_mm_px_used).toBe(2);
    expect(r.radius_m).toBeNull();
  });
  test("sin GSD todo es null", () => {
    const r = measurementsForSave(box, cap({ gsd_mm_px: null }), { width_mm: 5 });
    expect(r).toEqual({
      width_mm: null,
      length_mm: null,
      area_mm2: null,
      radius_m: null,
      radius_start_m: null,
      radius_end_m: null,
      gsd_mm_px_used: null,
    });
  });
  test("captura con eje: medidas sobre la pala y radios de inicio y fin", () => {
    const N = 4000;
    const region: Region = { type: "box", points: [[1900 / N, 1990 / N], [2100 / N, 2010 / N]] };
    const r = measurementsForSave(
      region,
      cap({ width_px: N, height_px: N, gsd_mm_px: 1, radius_center_m: 40, axis_image_deg: 90, axis_view_deg: 90, focal_px: 1000 }),
    );
    expect(r).toEqual({
      length_mm: 200,
      width_mm: 20,
      area_mm2: 4000,
      radius_m: 40,
      radius_start_m: 39.9,
      radius_end_m: 40.1,
      gsd_mm_px_used: 1,
    });
  });
});

describe("patchMeasurements", () => {
  const m: SavedMeasurements = {
    width_mm: 200,
    length_mm: 20,
    area_mm2: 4000,
    radius_m: 40,
    radius_start_m: 39.99,
    radius_end_m: 40.01,
    gsd_mm_px_used: 1,
  };
  const old = { radius_start_m: null, radius_end_m: null };

  test("editar solo notas de un daño sin inicio ni fin: no se rellenan (no se marca como corregido)", () => {
    const r = patchMeasurements(old, false, m);
    expect("radius_start_m" in r).toBe(false);
    expect("radius_end_m" in r).toBe(false);
    expect(r).toEqual({ width_mm: 200, length_mm: 20, area_mm2: 4000, radius_m: 40, gsd_mm_px_used: 1 });
  });
  test("editar la región: todas las medidas, inicio y fin incluidos", () => {
    expect(patchMeasurements(old, true, m)).toEqual(m);
  });
  test("daño que ya tiene inicio y fin: se recalculan aunque la región no cambie", () => {
    expect(patchMeasurements({ radius_start_m: 39.5, radius_end_m: 40.5 }, false, m)).toEqual(m);
  });
  test("solo uno de los dos guardado: se recalculan", () => {
    expect(patchMeasurements({ radius_start_m: 39.5, radius_end_m: null }, false, m)).toEqual(m);
  });
  test("no muta las medidas recibidas", () => {
    patchMeasurements(old, false, m);
    expect(m.radius_start_m).toBe(39.99);
  });
});

describe("findingTypeMatches", () => {
  test("acepta activo del mismo dominio", () => {
    expect(findingTypeMatches({ domain: "wind_blade", is_active: true }, "wind_blade")).toBe(true);
  });
  test("rechaza inexistente, inactivo o de otro dominio", () => {
    expect(findingTypeMatches(null, "wind_blade")).toBe(false);
    expect(findingTypeMatches({ domain: "wind_blade", is_active: false }, "wind_blade")).toBe(false);
    expect(findingTypeMatches({ domain: "solar", is_active: true }, "wind_blade")).toBe(false);
  });
});

describe("oneOrNull", () => {
  test("normaliza objeto, lista y vacío", () => {
    expect(oneOrNull({ a: 1 })).toEqual({ a: 1 });
    expect(oneOrNull([{ a: 1 }, { a: 2 }])).toEqual({ a: 1 });
    expect(oneOrNull([])).toBeNull();
    expect(oneOrNull(null)).toBeNull();
    expect(oneOrNull(undefined)).toBeNull();
  });
});

describe("mediaUrlMaps", () => {
  const T1 = "2026-01-01T00:00:00+00:00";
  const T2 = "2026-03-03T00:00:00+00:00";
  const SHA = "a".repeat(64);
  const caps = (sha: string, updated: string) => [
    { id: "c1", preview_path: "o/p.webp", thumb_path: "o/t.webp", sha256: sha, updated_at: updated },
    { id: "c2", preview_path: null, thumb_path: null, sha256: sha, updated_at: updated },
  ];
  const strip = (path: string, updated: string) => [{ id: "m1", path, updated_at: updated }];
  const HASHED = "o/mosaics/m1/strip-ab12cd34.webp";

  test("devuelve URLs /api/media por ruta (nunca URLs firmadas) con versión de contenido", () => {
    const { previewUrls, thumbUrls, stripUrls } = mediaUrlMaps(caps(SHA, T1), strip(HASHED, T1));
    expect(previewUrls.get("o/p.webp")).toBe(`/api/media/preview/c1?v=${captureVersion(SHA, "o/p.webp", T1)}`);
    expect(thumbUrls.get("o/t.webp")).toBe(`/api/media/thumb/c1?v=${captureVersion(SHA, "o/t.webp", T1)}`);
    expect(stripUrls.get(HASHED)).toBe(`/api/media/strip/m1?v=${mosaicVersion(HASHED, T1)}`);
    expect(previewUrls.size).toBe(1);
    expect(thumbUrls.size).toBe(1);
    for (const u of [...previewUrls.values(), ...thumbUrls.values(), ...stripUrls.values()]) expect(u).not.toMatch(/token|supabase|storage|o\/p|o\/t/i);
  });
  test("cambio de contenido (sha256) cambia v; un UPDATE de la fila (updated_at) no", () => {
    const a = mediaUrlMaps(caps(SHA, T1), []).previewUrls.get("o/p.webp");
    expect(mediaUrlMaps(caps("b".repeat(64), T1), []).previewUrls.get("o/p.webp")).not.toBe(a);
    expect(mediaUrlMaps(caps(SHA, T2), []).previewUrls.get("o/p.webp")).toBe(a);
  });
  test("tira con hash: calibrar (updated_at) no cambia v, reprocesar (ruta nueva) sí", () => {
    const a = mediaUrlMaps([], strip(HASHED, T1)).stripUrls.get(HASHED);
    expect(mediaUrlMaps([], strip(HASHED, T2)).stripUrls.get(HASHED)).toBe(a);
    const NEW = "o/mosaics/m1/strip-ffffffff.webp";
    expect(mediaUrlMaps([], strip(NEW, T1)).stripUrls.get(NEW)).not.toBe(a);
  });
  test("tira antigua sin hash: updated_at sí cambia v", () => {
    const OLD = "o/mosaics/m1/strip.webp";
    expect(mediaUrlMaps([], strip(OLD, T2)).stripUrls.get(OLD)).not.toBe(mediaUrlMaps([], strip(OLD, T1)).stripUrls.get(OLD));
  });
});
