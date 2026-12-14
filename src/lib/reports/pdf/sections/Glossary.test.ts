import { describe, expect, it } from "vitest";
import { GLOSSARY_CATEGORIES } from "./Glossary";

describe("Glossary", () => {
  it("la tabla de categorías va de la más crítica a la más leve", () => {
    expect([...GLOSSARY_CATEGORIES]).toEqual([5, 4, 3, 2, 1]);
  });
});
