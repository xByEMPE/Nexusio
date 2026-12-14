import { describe, expect, it } from "vitest";
import { dictionaryPhrase, DroneModelSchema, GlossaryEntrySchema, ManualTranslationSchema } from "./reports-schemas";

const ok = { source_es: "fisura", target_en: "crack", kind: "term" as const };

describe("GlossaryEntrySchema", () => {
  it("acepta una entrada válida y recorta espacios", () => {
    const r = GlossaryEntrySchema.safeParse({ ...ok, source_es: "  fisura  " });
    expect(r.success && r.data.source_es).toBe("fisura");
  });
  it("rechaza texto vacío o solo espacios", () => {
    expect(GlossaryEntrySchema.safeParse({ ...ok, source_es: "" }).success).toBe(false);
    expect(GlossaryEntrySchema.safeParse({ ...ok, target_en: "   " }).success).toBe(false);
  });
  it("rechaza más de 300 caracteres", () => {
    expect(GlossaryEntrySchema.safeParse({ ...ok, source_es: "a".repeat(301) }).success).toBe(false);
    expect(GlossaryEntrySchema.safeParse({ ...ok, source_es: "a".repeat(300) }).success).toBe(true);
  });
  it("rechaza tabuladores y saltos de línea", () => {
    expect(GlossaryEntrySchema.safeParse({ ...ok, source_es: "a\tb" }).success).toBe(false);
    expect(GlossaryEntrySchema.safeParse({ ...ok, target_en: "a\nb" }).success).toBe(false);
    expect(GlossaryEntrySchema.safeParse({ ...ok, target_en: "a\rb" }).success).toBe(false);
  });
  it("rechaza un kind fuera de term/phrase", () => {
    expect(GlossaryEntrySchema.safeParse({ ...ok, kind: "word" }).success).toBe(false);
    expect(GlossaryEntrySchema.safeParse({ ...ok, kind: "phrase" }).success).toBe(true);
  });
  it("rechaza un id que no es uuid", () => {
    expect(GlossaryEntrySchema.safeParse({ ...ok, id: "x" }).success).toBe(false);
  });
});

describe("DroneModelSchema", () => {
  it("exige nombre de 1 a 100 caracteres", () => {
    expect(DroneModelSchema.safeParse({ name: "" }).success).toBe(false);
    expect(DroneModelSchema.safeParse({ name: "a".repeat(101) }).success).toBe(false);
    expect(DroneModelSchema.safeParse({ name: "DJI M4E" }).success).toBe(true);
  });
  it("rechaza resolution_mp negativa o cero y acepta null", () => {
    expect(DroneModelSchema.safeParse({ name: "x", resolution_mp: -1 }).success).toBe(false);
    expect(DroneModelSchema.safeParse({ name: "x", resolution_mp: 0 }).success).toBe(false);
    expect(DroneModelSchema.safeParse({ name: "x", resolution_mp: 20 }).success).toBe(true);
    expect(DroneModelSchema.safeParse({ name: "x", resolution_mp: null }).success).toBe(true);
  });
  it("los textos opcionales vacíos pasan a null", () => {
    const r = DroneModelSchema.safeParse({ name: "x", sensor: "  ", notes_es: "" });
    expect(r.success && r.data.sensor).toBeNull();
    expect(r.success && r.data.notes_es).toBeNull();
  });
});

describe("ManualTranslationSchema", () => {
  const base = { findingId: "6f1b8c1e-2b8e-4a53-9d5d-5b1d2f6f7a10", text: "Crack", addToDictionary: false };
  it("rechaza vacío y más de 2000 caracteres", () => {
    expect(ManualTranslationSchema.safeParse({ ...base, text: "  " }).success).toBe(false);
    expect(ManualTranslationSchema.safeParse({ ...base, text: "a".repeat(2001) }).success).toBe(false);
    expect(ManualTranslationSchema.safeParse({ ...base, text: "a".repeat(2000) }).success).toBe(true);
  });
  it("permite saltos de línea", () => {
    expect(ManualTranslationSchema.safeParse({ ...base, text: "a\nb" }).success).toBe(true);
  });
});

describe("dictionaryPhrase", () => {
  it("devuelve el comentario recortado cuando es apto", () => {
    expect(dictionaryPhrase("  Perdida de guardapolvo ")).toBe("Perdida de guardapolvo");
  });
  it("null con saltos de línea, tabuladores, vacío o más de 300", () => {
    expect(dictionaryPhrase("a\nb")).toBeNull();
    expect(dictionaryPhrase("a\tb")).toBeNull();
    expect(dictionaryPhrase("   ")).toBeNull();
    expect(dictionaryPhrase("a".repeat(301))).toBeNull();
  });
});
