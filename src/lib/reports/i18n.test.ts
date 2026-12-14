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

describe("textos propios (plantilla 2)", () => {
  const expected = {
    es: {
      summary: {
        priority5: "Categoría 5, atención urgente: hay daños críticos. Se recomienda detener el aerogenerador hasta evaluarlos y repararlos.",
        priority4: "Categoría 4, prioridad alta: programar a corto plazo el mantenimiento de los daños severos.",
        priority3: "Categoría 3, seguimiento: vigilar los daños moderados en las próximas inspecciones para detectar si avanzan.",
        regular: "Mantener inspecciones periódicas para seguir la evolución de las palas.",
        review: "Consultar la ficha de cada daño para decidir la acción puntual que requiere.",
      },
      actions: [
        "Sin intervención. Registrar y revisar en la siguiente inspección.",
        "Sin intervención inmediata. Dar seguimiento en la siguiente inspección.",
        "El aerogenerador puede seguir operando. Incluir la reparación en el próximo mantenimiento programado.",
        "Limitar la carga cuando sea posible y reparar en un paro programado dentro de 1 a 2 meses.",
        "Detener el aerogenerador de inmediato y no reanudar la operación hasta evaluar y reparar el daño.",
      ],
      intro: "Esta inspección fue visual y desde el exterior de la pala. La norma DNV-ST-0376 sugiere complementar la evaluación con la revisión de los siguientes aspectos:",
      lead: "Para detectar daños que no se ven desde fuera, conviene programar una inspección interior de las palas y una revisión del sistema de protección contra rayos (LPS) que cubra:",
      items: [
        "Estado de los laminados, por fuera y por dentro.",
        "Uniones adhesivas de los bordes de ataque y de salida.",
        "Uniones adhesivas interiores, como las del alma de cortante.",
        "Componentes montados en la pala, como los del sistema de protección contra rayos.",
        "Huellas de impactos de rayo.",
        "Corrosión y precarga de los pernos.",
      ],
    },
    en: {
      summary: {
        priority5: "Category 5, urgent attention: critical damage was found. Stopping the turbine until it is assessed and repaired is recommended.",
        priority4: "Category 4, high priority: schedule maintenance for the severe damage in the short term.",
        priority3: "Category 3, follow-up: watch the moderate damage in upcoming inspections to detect any progression.",
        regular: "Keep periodic inspections to track how the blades evolve.",
        review: "Check each damage sheet to decide the specific action it needs.",
      },
      actions: [
        "No intervention. Record it and review it at the next inspection.",
        "No immediate intervention. Follow up at the next inspection.",
        "The turbine can keep operating. Include the repair in the next scheduled maintenance.",
        "Limit the load where possible and repair during a scheduled shutdown within 1 to 2 months.",
        "Stop the turbine immediately and do not resume operation until the damage is assessed and repaired.",
      ],
      intro: "This was an external visual inspection of the blade. DNV-ST-0376 suggests complementing the assessment with a review of the following aspects:",
      lead: "To detect damage that cannot be seen from the outside, plan an internal blade inspection and a review of the lightning protection system (LPS) covering:",
      items: [
        "Condition of the laminates, outside and inside.",
        "Adhesive joints at the leading and trailing edges.",
        "Internal adhesive bonds, such as the shear web bonds.",
        "Components mounted on the blade, such as those of the lightning protection system.",
        "Signs of lightning strikes.",
        "Corrosion and preload of the bolts.",
      ],
    },
  } as const;

  for (const lang of ["es", "en"] as const) {
    const t = REPORT_TEXT[lang];
    const e = expected[lang];
    it(`${lang}: resumen, acciones y recomendaciones son los textos del spec`, () => {
      const { priority5, priority4, priority3, regular, review } = t.summary;
      expect({ priority5, priority4, priority3, regular, review }).toEqual(e.summary);
      expect([1, 2, 3, 4, 5].map((n) => t.categories[n as 1 | 2 | 3 | 4 | 5].action)).toEqual(e.actions);
      expect(t.recommendations.intro).toBe(e.intro);
      expect(t.recommendations.lead).toBe(e.lead);
      expect(t.recommendations.items).toEqual(e.items);
      expect(t.recommendations.items).toHaveLength(6);
    });
  }

  it("las descripciones de las categorías no cambian", () => {
    expect([1, 2, 3, 4, 5].map((n) => REPORT_TEXT.es.categories[n as 1 | 2 | 3 | 4 | 5].description)).toEqual([
      "Daño estético.",
      "Menor. Sin impacto en la integridad funcional de la pala.",
      "Funcional. Impacto menor en la integridad funcional de la pala.",
      "Daño serio. Impacto en la integridad funcional o estructural de la pala.",
      "Daño crítico. Integridad estructural severamente comprometida.",
    ]);
  });
});
