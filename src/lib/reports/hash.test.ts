import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson, noteHash, normalizeNote, reportHash } from "./hash";
import type { ReportRaw } from "./types";
import { REPORT_TEMPLATE_VERSION } from "./version";

function makeRaw(): ReportRaw {
  return {
    inspection: {
      id: "i1",
      projectId: "p1",
      inspectedAt: "2026-12-01T10:00:00Z",
      pilotName: "Ana",
      droneModel: "M4E",
      bladeLengthM: 60,
    },
    park: { name: "Parque Sur" },
    turbine: { name: "T-01", code: null, lat: null, lon: null, manufacturer: null, model: null, bladeLengthM: null },
    drone: null,
    findings: [
      {
        id: "f1",
        captureId: null,
        mosaicId: null,
        typeLabelEs: "Erosión",
        typeLabelEn: "Erosion",
        severity: 3,
        widthMm: null,
        lengthMm: null,
        radiusM: null,
        region: null,
        notes: "Pérdida de guardapolvo.",
        blade: "A",
        face: "LE",
        capture: null,
      },
    ],
    mosaics: [],
    capturedBlades: ["A"],
    translations: { f1: { text: "Loss of dust cover", sourceHash: "abc" } },
  };
}

describe("noteHash", () => {
  it("ignora acentos, mayúsculas, espacios repetidos y punto final", () => {
    expect(noteHash("Pérdida de guardapolvo.")).toBe(noteHash("perdida  de GUARDAPOLVO"));
    expect(normalizeNote("  Pérdida  de GUARDAPOLVO. ")).toBe("perdida de guardapolvo");
  });
});

describe("canonicalJson", () => {
  it("ordena claves recursivamente y omite undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 1 } })).toBe('{"a":{"c":1,"d":2},"b":1}');
    expect(canonicalJson({ a: undefined, b: [1, { y: 1, x: 2 }] })).toBe('{"b":[1,{"x":2,"y":1}]}');
  });
});

describe("reportHash", () => {
  it("es hex de 64 caracteres", () => {
    expect(reportHash(makeRaw(), "es", 0)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("no depende del orden de claves", () => {
    const a = makeRaw();
    const b = JSON.parse(JSON.stringify(a)) as ReportRaw;
    const reordered = { translations: b.translations, capturedBlades: b.capturedBlades, mosaics: b.mosaics, findings: b.findings, drone: b.drone, turbine: b.turbine, park: b.park, inspection: b.inspection } as ReportRaw;
    expect(reportHash(reordered, "en", 0)).toBe(reportHash(a, "en", 0));
  });

  it("cambia si cambian las palas fotografiadas (una pala limpia aparece en el reporte)", () => {
    const a = makeRaw();
    const b = makeRaw();
    b.capturedBlades = ["A", "B"];
    expect(reportHash(b, "es", 0)).not.toBe(reportHash(a, "es", 0));
  });

  it("cambia si cambian las notas de un daño", () => {
    const a = makeRaw();
    const b = makeRaw();
    b.findings[0]!.notes = "Otra cosa";
    expect(reportHash(b, "es", 0)).not.toBe(reportHash(a, "es", 0));
  });

  it("una traducción distinta solo cambia el hash en inglés", () => {
    const a = makeRaw();
    const b = makeRaw();
    b.translations.f1 = { text: "Different", sourceHash: "abc" };
    expect(reportHash(b, "es", 0)).toBe(reportHash(a, "es", 0));
    expect(reportHash(b, "en", 0)).not.toBe(reportHash(a, "en", 0));
  });

  it("untranslatedCount solo afecta al inglés", () => {
    const a = makeRaw();
    expect(reportHash(a, "es", 2)).toBe(reportHash(a, "es", 0));
    expect(reportHash(a, "en", 2)).not.toBe(reportHash(a, "en", 0));
  });

  it("extra (p. ej. siteUrl) cambia la huella; sin extra la carga es la de siempre", () => {
    const a = makeRaw();
    const legacy = createHash("sha256")
      .update(canonicalJson({ v: REPORT_TEMPLATE_VERSION, lang: "es", raw: { ...a, translations: {} }, untranslatedCount: 0 }))
      .digest("hex");
    expect(reportHash(a, "es", 0)).toBe(legacy);
    expect(reportHash(a, "es", 0, { siteUrl: "https://a.test" })).not.toBe(reportHash(a, "es", 0, { siteUrl: "https://b.test" }));
    expect(reportHash(a, "es", 0, { siteUrl: "https://a.test" })).not.toBe(legacy);
  });

  it("el método de la inspección entra en la huella (decide la línea «Radio inicio–fin»)", () => {
    const a = makeRaw();
    const ss = { ...a, inspection: { ...a.inspection, method: "single_stop" as const } };
    const std = { ...a, inspection: { ...a.inspection, method: "standard" as const } };
    expect(reportHash(ss, "es", 0)).not.toBe(reportHash(std, "es", 0));
    expect(reportHash(ss, "es", 0)).not.toBe(reportHash(a, "es", 0));
  });

  it("la plantilla es la versión 3 y la huella cambia con la versión", () => {
    expect(REPORT_TEMPLATE_VERSION).toBe(3);
    const a = makeRaw();
    const withVersion = (v: number) =>
      createHash("sha256")
        .update(canonicalJson({ v, lang: "es", raw: { ...a, translations: {} }, untranslatedCount: 0 }))
        .digest("hex");
    expect(reportHash(a, "es", 0)).toBe(withVersion(3));
    expect(reportHash(a, "es", 0)).not.toBe(withVersion(2));
  });
});
