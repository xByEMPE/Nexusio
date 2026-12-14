import { describe, expect, it } from "vitest";
import { noteHash } from "./hash";
import { parseTranslationFilters, translationState } from "./translation-state";

const P = "11111111-1111-4111-8111-111111111111";
const I = "22222222-2222-4222-8222-222222222222";

describe("translationState", () => {
  it("sin traducción guardada → missing", () => {
    expect(translationState("Grieta en el borde", undefined)).toEqual({ kind: "missing", text: null, origin: null });
  });

  it("huella igual a la del comentario → fresh, con su texto y origen", () => {
    const t = { source_hash: noteHash("Grieta en el borde"), text: "Crack on the edge", origin: "deepl" };
    expect(translationState("Grieta en el borde", t)).toEqual({ kind: "fresh", text: "Crack on the edge", origin: "deepl" });
  });

  it("huella de otro comentario → stale, sin texto vigente", () => {
    const t = { source_hash: noteHash("Grieta"), text: "Crack", origin: "manual" };
    expect(translationState("Grieta en el borde", t)).toEqual({ kind: "stale", text: null, origin: null });
  });

  it("un comentario con espacios al final sigue vigente (noteHash normaliza)", () => {
    const t = { source_hash: noteHash("Grieta en el borde"), text: "Crack on the edge", origin: "dictionary" };
    expect(translationState("Grieta en el borde   ", t).kind).toBe("fresh");
    expect(translationState("Grieta  en el borde.", t).kind).toBe("fresh");
  });
});

describe("parseTranslationFilters", () => {
  it("sin parámetros: pendientes, página 1, sin proyecto ni inspección", () => {
    expect(parseTranslationFilters({})).toEqual({ projectId: undefined, inspectionId: undefined, status: "pending", page: 1 });
  });

  it("lee proyecto, inspección, estado y página", () => {
    expect(parseTranslationFilters({ proyecto: P, inspeccion: I, estado: "todas", pagina: "3" })).toEqual({
      projectId: P,
      inspectionId: I,
      status: "all",
      page: 3,
    });
    expect(parseTranslationFilters({ estado: "pendientes" }).status).toBe("pending");
  });

  it("valores inválidos vuelven a los de por defecto", () => {
    expect(parseTranslationFilters({ proyecto: "x", inspeccion: "1; drop", estado: "otras", pagina: "-2" })).toEqual({
      projectId: undefined,
      inspectionId: undefined,
      status: "pending",
      page: 1,
    });
    expect(parseTranslationFilters({ pagina: "2.5" }).page).toBe(1);
    expect(parseTranslationFilters({ pagina: "abc" }).page).toBe(1);
    expect(parseTranslationFilters({ pagina: ["4", "5"] }).page).toBe(4);
  });

  it("la inspección solo cuenta con un proyecto elegido", () => {
    expect(parseTranslationFilters({ inspeccion: I }).inspectionId).toBeUndefined();
  });
});
