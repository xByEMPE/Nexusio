import { describe, expect, it } from "vitest";
import { noteHash } from "./hash";
import { matchPhrase, planTranslations } from "./translate";

const phrases = [{ source_es: "Perdida de guardapolvo", target_en: "Dust boot missing" }];

describe("matchPhrase", () => {
  it("encuentra la semilla ignorando acentos, mayúsculas y punto final", () => {
    expect(matchPhrase("Pérdida de guardapolvo.", phrases)).toBe("Dust boot missing");
  });
  it("devuelve null si no hay coincidencia exacta", () => {
    expect(matchPhrase("Pérdida de guardapolvo en raíz", phrases)).toBeNull();
  });
});

describe("planTranslations", () => {
  it("omite vacíos y vigentes y separa diccionario/máquina", () => {
    const plan = planTranslations(
      [
        { id: "a", notes: null },
        { id: "b", notes: "   " },
        { id: "c", notes: "ya traducida" },
        { id: "d", notes: "Pérdida de guardapolvo." },
        { id: "e", notes: "Grieta larga en borde" },
        { id: "f", notes: "nota cambiada" },
      ],
      { c: { sourceHash: noteHash("ya traducida") }, f: { sourceHash: "viejo" } },
      phrases,
    );
    expect(plan.fromDictionary).toEqual([{ id: "d", text: "Dust boot missing" }]);
    expect(plan.toMachine).toEqual([
      { id: "e", text: "Grieta larga en borde" },
      { id: "f", text: "nota cambiada" },
    ]);
  });
});
