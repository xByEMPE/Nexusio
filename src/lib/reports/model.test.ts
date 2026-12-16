import { describe, expect, it } from "vitest";
import { buildReportModel, numberDamages } from "./model";
import { noteHash } from "./hash";
import type { DamageEntry, Face, RawFinding, RawMosaic, ReportRaw } from "./types";

function finding(p: Partial<RawFinding> & { id: string }): RawFinding {
  return {
    captureId: null,
    mosaicId: null,
    typeLabelEs: "Erosión",
    typeLabelEn: "Erosion",
    severity: 3,
    widthMm: 10,
    lengthMm: 20,
    radiusM: 5,
    region: null,
    notes: null,
    blade: "A",
    face: "LE",
    capture: null,
    ...p,
  };
}

function mosaic(id: string, blade: RawMosaic["blade"], face: Face | null, updatedAt = "2026-12-01T00:00:00Z"): RawMosaic {
  return {
    id, blade, face, format: "image", path: `p/${id}`, widthPx: 100, heightPx: 50,
    rootRowPx: null, tipRowPx: null, rootAtTop: null, mmPerPx: null, updatedAt,
  };
}

function raw(over: Partial<ReportRaw> = {}): ReportRaw {
  return {
    inspection: {
      id: "i1", projectId: "p1", inspectedAt: "2026-12-05T15:00:00Z", pilotName: null,
      droneModel: null, bladeLengthM: null,
    },
    park: { name: "Parque X" },
    turbine: { name: "T-01", code: null, lat: 16.5353021, lon: -94.9934819, manufacturer: null, model: null, bladeLengthM: null },
    drone: null,
    findings: [],
    mosaics: [],
    capturedBlades: [],
    translations: {},
    ...over,
  };
}

function byId<K extends string>(list: DamageEntry[]): Record<K, DamageEntry> {
  return new Proxy(Object.fromEntries(list.map((d) => [d.findingId, d])) as Record<K, DamageEntry>, {
    get: (t, k: string) => {
      const v = (t as Record<string, DamageEntry | undefined>)[k];
      if (!v) throw new Error(`missing ${k}`);
      return v;
    },
  });
}

const opts = { lang: "es" as const, siteUrl: "https://x.test", generatedAt: new Date("2026-12-14T18:00:00Z"), reportCode: "R-1" };

describe("buildReportModel", () => {
  it("numera 1..n por pala: severidad desc, radio desc (nulos al final), id", () => {
    const m = buildReportModel(raw({
      findings: [
        finding({ id: "f-d", severity: 2, radiusM: 9 }),
        finding({ id: "f-b", severity: 4, radiusM: null }),
        finding({ id: "f-a", severity: 4, radiusM: 3 }),
        finding({ id: "f-c", severity: 4, radiusM: 3 }),
        finding({ id: "g-1", blade: "B", severity: 1 }),
      ],
    }), opts);
    const a = m.blades.find((b) => b.blade === "A")!;
    expect(a.damages.map((d) => [d.number, d.findingId])).toEqual([[1, "f-a"], [2, "f-c"], [3, "f-b"], [4, "f-d"]]);
    expect(m.blades.find((b) => b.blade === "B")!.damages[0]!.number).toBe(1);
  });

  it("totales por severidad y pala con claves siempre presentes", () => {
    const m = buildReportModel(raw({
      findings: [finding({ id: "1", severity: 5 }), finding({ id: "2", severity: 5, blade: "C" }), finding({ id: "3", blade: null, severity: 1 })],
    }), opts);
    expect(m.totals.all).toBe(3);
    expect(m.totals.bySeverity).toEqual({ 1: 1, 2: 0, 3: 0, 4: 0, 5: 2 });
    expect(m.totals.byBlade).toEqual({ A: 1, B: 0, C: 1 });
  });

  it("0 daños: blades = palas con tira, totales en 0", () => {
    const m = buildReportModel(raw({ mosaics: [mosaic("m1", "B", "PS")] }), opts);
    expect(m.totals.all).toBe(0);
    expect(m.totals.byBlade).toEqual({ A: 0, B: 0, C: 0 });
    expect(m.blades.map((b) => b.blade)).toEqual(["B"]);
    expect(m.blades[0]!.damages).toEqual([]);
    expect(m.bladesInspected).toEqual(["B"]);
  });

  it("0 daños y sin tiras: sin secciones", () => {
    const m = buildReportModel(raw(), opts);
    expect(m.blades).toEqual([]);
    expect(m.bladesInspected).toEqual([]);
  });

  it("pala fotografiada sin daños ni tira: cuenta como inspeccionada y tiene su sección (limpia)", () => {
    const m = buildReportModel(
      raw({ capturedBlades: ["A", "C"], findings: [finding({ id: "f1", blade: "A" })], mosaics: [mosaic("m1", "B", "PS")] }),
      opts,
    );
    expect(m.bladesInspected).toEqual(["A", "B", "C"]);
    expect(m.blades.map((b) => b.blade)).toEqual(["A", "B", "C"]);
    expect(m.blades[2]).toEqual({ blade: "C", damages: [], strips: [] });
  });

  it("conserva nulos en medidas, radio y región", () => {
    const m = buildReportModel(raw({
      findings: [finding({ id: "n", radiusM: null, lengthMm: null, widthMm: null, region: null })],
    }), opts);
    const d = m.blades[0]!.damages[0]!;
    expect([d.radiusM, d.lengthMm, d.widthMm, d.finding.region]).toEqual([null, null, null, null]);
  });

  it("lleva radio inicio y fin cuando existen y null cuando no", () => {
    const m = buildReportModel(raw({
      findings: [
        finding({ id: "ss", radiusStartM: 12.34, radiusEndM: 15.8 }),
        finding({ id: "std" }),
      ],
    }), opts);
    const byId = Object.fromEntries(m.blades[0]!.damages.map((d) => [d.findingId, d]));
    expect([byId.ss!.radiusStartM, byId.ss!.radiusEndM]).toEqual([12.34, 15.8]);
    expect([byId.std!.radiusStartM, byId.std!.radiusEndM]).toEqual([null, null]);
  });

  it("lleva el método de la inspección (null si no lo trae)", () => {
    const base = raw();
    expect(buildReportModel(base, opts).method).toBeNull();
    for (const method of ["single_stop", "standard", null] as const) {
      expect(buildReportModel({ ...base, inspection: { ...base.inspection, method } }, opts).method).toBe(method);
    }
  });

  it("en: traducción vigente se usa; hash viejo -> original + sin traducir", () => {
    const base = [
      finding({ id: "ok", notes: "Grieta  profunda." }),
      finding({ id: "old", notes: "Otra nota" }),
      finding({ id: "none", notes: "Sin traducción" }),
      finding({ id: "empty", notes: null }),
      finding({ id: "blank", notes: "" }),
    ];
    const m = buildReportModel(raw({
      findings: base,
      translations: {
        ok: { text: "Deep crack", sourceHash: noteHash("Grieta profunda") },
        old: { text: "Stale", sourceHash: "deadbeef" },
      },
    }), { ...opts, lang: "en" });
    const by = byId<"ok" | "old" | "none" | "empty" | "blank">(m.blades[0]!.damages);
    expect([by.ok.comment, by.ok.commentUntranslated]).toEqual(["Deep crack", false]);
    expect([by.old.comment, by.old.commentUntranslated]).toEqual(["Otra nota", true]);
    expect([by.none.comment, by.none.commentUntranslated]).toEqual(["Sin traducción", true]);
    expect([by.empty.comment, by.empty.commentUntranslated]).toEqual(["", false]);
    expect([by.blank.comment, by.blank.commentUntranslated]).toEqual(["", false]);
  });

  it("es: comentario original, nunca sin traducir", () => {
    const m = buildReportModel(raw({
      findings: [finding({ id: "a", notes: "Nota" }), finding({ id: "b", notes: null })],
      translations: { a: { text: "Note", sourceHash: noteHash("Nota") } },
    }), opts);
    const by = byId<"a" | "b">(m.blades[0]!.damages);
    expect([by.a.comment, by.a.commentUntranslated]).toEqual(["Nota", false]);
    expect([by.b.comment, by.b.commentUntranslated]).toEqual(["", false]);
  });

  it("typeLabel cambia con el idioma", () => {
    const r = raw({ findings: [finding({ id: "a" })] });
    expect(buildReportModel(r, opts).blades[0]!.damages[0]!!.typeLabel).toBe("Erosión");
    expect(buildReportModel(r, { ...opts, lang: "en" }).blades[0]!.damages[0]!!.typeLabel).toBe("Erosion");
  });

  it("strips: PS y SS directas", () => {
    const m = buildReportModel(raw({ mosaics: [mosaic("s", "A", "SS"), mosaic("p", "A", "PS"), mosaic("l", "A", "LE")] }), opts);
    expect(m.blades[0]!.strips.map((s) => [s.face, s.mosaic.id])).toEqual([["PS", "p"], ["SS", "s"]]);
  });

  it("strips: falta PS -> LE ocupa su lugar; falta SS -> el LE/TE no usado", () => {
    const noPs = buildReportModel(raw({ mosaics: [mosaic("s", "A", "SS"), mosaic("l", "A", "LE"), mosaic("t", "A", "TE")] }), opts);
    expect(noPs.blades[0]!.strips.map((s) => [s.face, s.mosaic.id])).toEqual([["LE", "l"], ["SS", "s"]]);
    const noPsLe = buildReportModel(raw({ mosaics: [mosaic("s", "A", "SS"), mosaic("t", "A", "TE")] }), opts);
    expect(noPsLe.blades[0]!.strips.map((s) => s.face)).toEqual(["TE", "SS"]);
    const noSs = buildReportModel(raw({ mosaics: [mosaic("p", "A", "PS"), mosaic("l", "A", "LE"), mosaic("t", "A", "TE")] }), opts);
    expect(noSs.blades[0]!.strips.map((s) => s.face)).toEqual(["PS", "LE"]);
    const noBoth = buildReportModel(raw({ mosaics: [mosaic("l", "A", "LE"), mosaic("t", "A", "TE")] }), opts);
    expect(noBoth.blades[0]!.strips.map((s) => [s.face, s.mosaic.id])).toEqual([["LE", "l"], ["TE", "t"]]);
  });

  it("strips: una sola cara disponible deja un hueco fuera; ignora mosaicos sin pala o cara", () => {
    const m = buildReportModel(raw({ mosaics: [mosaic("l", "A", "LE"), mosaic("x", null, "PS"), mosaic("y", "B", null)] }), opts);
    expect(m.blades.map((b) => b.blade)).toEqual(["A"]);
    expect(m.blades[0]!.strips.map((s) => s.face)).toEqual(["LE"]);
  });

  it("strips: mismo pala y cara -> gana el updatedAt más reciente", () => {
    const m = buildReportModel(raw({
      mosaics: [mosaic("old", "A", "PS", "2026-12-01T00:00:00Z"), mosaic("new", "A", "PS", "2026-12-03T00:00:00Z"), mosaic("mid", "A", "PS", "2026-12-02T00:00:00Z")],
    }), opts);
    expect(m.blades[0]!.strips[0]!.mosaic.id).toBe("new");
  });

  it("daño sin pala: sección al final, cuenta en all pero no en byBlade", () => {
    const m = buildReportModel(raw({
      findings: [finding({ id: "x", blade: null, face: null }), finding({ id: "a" })],
      mosaics: [mosaic("c", "C", "PS")],
    }), opts);
    expect(m.blades.map((b) => b.blade)).toEqual(["A", "C", null]);
    expect(m.blades[2]!.strips).toEqual([]);
    expect(m.blades[2]!.damages[0]!.number).toBe(1);
    expect(m.totals.all).toBe(2);
    expect(m.totals.byBlade).toEqual({ A: 1, B: 0, C: 0 });
    expect(m.bladesInspected).toEqual(["A", "C"]);
  });

  it("link exacto, coords a 6 decimales, drone y park/turbine copiados", () => {
    const r = raw({ findings: [finding({ id: "abc" })], drone: { name: "M4E", manufacturer: null, sensor: null, resolutionMp: null, aperture: null, shutter: null, focal: null, notesEs: null, notesEn: null } });
    const m = buildReportModel(r, opts);
    expect(m.blades[0]!.damages[0]!.link).toBe("https://x.test/r/dano/abc");
    expect(m.coords).toBe("16.535302, -94.993482");
    expect(m.drone).toBe(r.drone);
    expect(m.park).toBe(r.park);
    expect(m.turbine).toBe(r.turbine);
    expect(m.reportCode).toBe("R-1");
    expect(m.lang).toBe("es");
  });

  it("longitud de pala: la del aerogenerador, si no la de la inspección, si no null", () => {
    const r = raw();
    const withTurbine = { ...r, turbine: { ...r.turbine, bladeLengthM: 40 }, inspection: { ...r.inspection, bladeLengthM: 38 } };
    expect(buildReportModel(withTurbine, opts).bladeLengthM).toBe(40);
    expect(buildReportModel({ ...r, inspection: { ...r.inspection, bladeLengthM: 38 } }, opts).bladeLengthM).toBe(38);
    expect(buildReportModel(r, opts).bladeLengthM).toBeNull();
  });

  it("longitud de pala ≤ 0 cuenta como faltante", () => {
    const r = raw();
    const zero = { ...r, turbine: { ...r.turbine, bladeLengthM: 0 }, inspection: { ...r.inspection, bladeLengthM: 38 } };
    expect(buildReportModel(zero, opts).bladeLengthM).toBe(38);
    const neg = { ...r, turbine: { ...r.turbine, bladeLengthM: -5 }, inspection: { ...r.inspection, bladeLengthM: 0 } };
    expect(buildReportModel(neg, opts).bladeLengthM).toBeNull();
  });

  it("coords null si falta lat o lon", () => {
    const r = raw();
    expect(buildReportModel({ ...r, turbine: { ...r.turbine, lat: null } }, opts).coords).toBeNull();
    expect(buildReportModel({ ...r, turbine: { ...r.turbine, lon: null } }, opts).coords).toBeNull();
  });

  it("fechas dd/mm/aaaa", () => {
    const m = buildReportModel(raw(), opts);
    expect(m.inspectionDate).toBe("05/12/2026");
    expect(m.generatedAt).toBe("14/12/2026");
  });

  it("fechas en America/Mexico_City: noche UTC no salta de día", () => {
    const r = raw();
    r.inspection.inspectedAt = "2026-12-06T03:30:00Z"; // 05/12 21:30 en CDMX
    const m = buildReportModel(r, { ...opts, generatedAt: new Date("2026-12-15T02:00:00Z") }); // 14/12 20:00 CDMX
    expect(m.inspectionDate).toBe("05/12/2026");
    expect(m.generatedAt).toBe("14/12/2026");
  });
});

describe("numberDamages", () => {
  it("da los mismos números que el reporte, con daños con y sin comentario en dos palas", () => {
    const findings = [
      finding({ id: "a-3", blade: "A", severity: 2, radiusM: 9, notes: "Erosión leve" }),
      finding({ id: "a-1", blade: "A", severity: 5, radiusM: 3, notes: null }),
      finding({ id: "a-2", blade: "A", severity: 4, radiusM: null, notes: "Grieta" }),
      finding({ id: "a-0", blade: "A", severity: 4, radiusM: 12, notes: "" }),
      finding({ id: "c-2", blade: "C", severity: 1, radiusM: 5, notes: "Suciedad" }),
      finding({ id: "c-1", blade: "C", severity: 3, radiusM: 5, notes: null }),
      finding({ id: "x-1", blade: null, face: null, severity: 3, notes: "Sin pala" }),
    ];
    const numbers = numberDamages(findings);
    const fromModel = new Map(
      buildReportModel(raw({ findings }), opts).blades.flatMap((b) => b.damages.map((d) => [d.findingId, d.number] as const)),
    );
    expect(numbers).toEqual(fromModel);
    expect(Object.fromEntries(numbers)).toEqual({ "a-1": 1, "a-0": 2, "a-2": 3, "a-3": 4, "c-1": 1, "c-2": 2, "x-1": 1 });
  });

  it("sin daños → mapa vacío", () => {
    expect(numberDamages([]).size).toBe(0);
  });
});
