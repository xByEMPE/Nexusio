import { describe, expect, it } from "vitest";
import { REPORT_TEXT, SEVERITY_COLORS, fill } from "./i18n";

/** Rutas de hojas: "a.b.0.c" → valor. Los arreglos cuentan por índice (mismo largo en ES y EN). */
function leaves(value: unknown, prefix = ""): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      for (const [p, leaf] of leaves(v, prefix ? `${prefix}.${k}` : k)) out.set(p, leaf);
    }
  } else {
    out.set(prefix, value);
  }
  return out;
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("REPORT_TEXT", () => {
  const es = leaves(REPORT_TEXT.es);
  const en = leaves(REPORT_TEXT.en);

  it("ES y EN tienen exactamente las mismas claves (recursivo)", () => {
    expect([...en.keys()].sort()).toEqual([...es.keys()].sort());
    expect(es.size).toBeGreaterThan(50);
  });

  it("ningún valor vacío; todas las hojas son texto", () => {
    for (const [lang, map] of [["es", es], ["en", en]] as const) {
      for (const [k, v] of map) {
        expect(typeof v, `${lang}:${k}`).toBe("string");
        expect((v as string).trim(), `${lang}:${k}`).not.toBe("");
      }
    }
  });

  it("las plantillas usan los mismos marcadores en ES y EN", () => {
    for (const [k, v] of es) {
      expect(placeholders(en.get(k) as string), k).toEqual(placeholders(v as string));
    }
  });

  it("glosario de 8 términos y categorías 1–5", () => {
    expect(REPORT_TEXT.es.glossary.terms).toHaveLength(8);
    expect(Object.keys(REPORT_TEXT.es.categories)).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("marca NEXUS, norma DNV-ST-0376 y sin marcas ajenas", () => {
    for (const lang of ["es", "en"] as const) {
      const all = [...leaves(REPORT_TEXT[lang]).values()].join("\n");
      expect(all).toContain("NEXUS");
      expect(all).toContain("DNV-ST-0376");
      expect(all).not.toMatch(/VND|Blade Platform|DNV[ -]?GL/i);
    }
    expect(REPORT_TEXT.es.footer.platform).toBe("Plataforma: NEXUS");
    expect(REPORT_TEXT.en.footer.platform).toBe("Platform: NEXUS");
    expect(REPORT_TEXT.es.labels.viewFullImage).toBe("Ver imagen completa");
    expect(REPORT_TEXT.en.labels.viewFullImage).toBe("View full image");
    expect(REPORT_TEXT.es.labels.untranslated).toBe("(sin traducir)");
    expect(REPORT_TEXT.en.labels.untranslated).toBe("(untranslated)");
  });

  it("conteo por pala «Daños: N» / «Damage findings: N»; Excel con «Fecha de generación»", () => {
    expect(fill(REPORT_TEXT.es.blade.damagesDetected, { count: 3 })).toBe("Daños: 3");
    expect(fill(REPORT_TEXT.en.blade.damagesDetected, { count: 3 })).toBe("Damage findings: 3");
    expect(REPORT_TEXT.es.xlsx.generatedAt).toBe("Fecha de generación");
    expect(REPORT_TEXT.en.xlsx.generatedAt).toBe("Generation date");
  });

  it("glosario: «Larguero» es «Spar cap» en inglés (igual que el diccionario de traducción)", () => {
    const es = REPORT_TEXT.es.glossary.terms.findIndex((t) => t.term === "Larguero");
    expect(es).toBeGreaterThanOrEqual(0);
    expect(REPORT_TEXT.en.glossary.terms[es]!.term).toBe("Spar cap");
  });

  it("introducción según las restricciones globales", () => {
    const vars = { date: "05/12/2026", turbine: "45", park: "Los Altos" };
    expect(fill(REPORT_TEXT.es.introduction.dateTurbine, vars)).toContain(
      "se realizó una inspección externa de palas en el aerogenerador 45 del parque Los Altos",
    );
    expect(fill(REPORT_TEXT.en.introduction.dateTurbine, vars)).toContain(
      "an external blade inspection was carried out on wind turbine 45 at the Los Altos wind farm",
    );
  });
});

describe("fill", () => {
  it("reemplaza marcadores y deja los desconocidos", () => {
    expect(fill("{a} y {b} {c}", { a: 1, b: "x" })).toBe("1 y x {c}");
  });
});

describe("SEVERITY_COLORS", () => {
  it("colores de la marca por categoría", () => {
    expect(SEVERITY_COLORS).toEqual({ 1: "#4CAF50", 2: "#008000", 3: "#FFFF00", 4: "#FFA600", 5: "#FF0000" });
  });
});
