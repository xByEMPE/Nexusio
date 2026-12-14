import { describe, expect, it } from "vitest";
import { clampText, longWordParts, userText } from "./format";
import { imageFormat } from "./Picture";

describe("userText", () => {
  it("normaliza saltos \\r\\n y \\r, tabuladores y controles", () => {
    expect(userText("a\r\nb\rc\td\u0007e")).toBe("a\nb\nc de");
  });
});

describe("longWordParts (corte de tokens largos sin espacios)", () => {
  it("palabras de hasta 24 caracteres quedan enteras", () => {
    expect(longWordParts("Delaminación")).toEqual(["Delaminación"]);
    expect(longWordParts("x".repeat(24))).toEqual(["x".repeat(24)]);
  });
  it("un token de 300 caracteres se parte en trozos de 12 que reconstruyen el original", () => {
    const tok = "ABCDEFGHIJ".repeat(30);
    const parts = longWordParts(tok);
    expect(parts.join("")).toBe(tok);
    expect(Math.max(...parts.map((p) => p.length))).toBe(12);
    expect(parts).toHaveLength(25);
  });
});

describe("clampText (comentario de la ficha)", () => {
  it("texto corto: igual", () => {
    expect(clampText("Erosión leve.", { maxLines: 8, charsPerLine: 75 })).toBe("Erosión leve.");
  });
  it("3000 caracteres: recorta a ~8 líneas y termina en «…»", () => {
    const out = clampText("palabra ".repeat(375), { maxLines: 8, charsPerLine: 75 });
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(8 * 75 + 1);
  });
  it("40 saltos de línea: como máximo 8 líneas", () => {
    const out = clampText(Array.from({ length: 41 }, (_, i) => `línea ${i}`).join("\n"), { maxLines: 8, charsPerLine: 75 });
    expect(out.split("\n")).toHaveLength(8);
    expect(out.endsWith("…")).toBe(true);
  });
  it("líneas largas cuentan por su alto estimado", () => {
    const out = clampText(`${"a".repeat(300)}\n${"b".repeat(300)}\n${"c".repeat(300)}`, { maxLines: 8, charsPerLine: 75 });
    expect(out.endsWith("…")).toBe(true);
    expect(out).not.toContain("c");
  });
});

describe("imageFormat", () => {
  it("JPEG y PNG por bytes mágicos; lo demás null", () => {
    expect(imageFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpg");
    expect(imageFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]))).toBe("png");
    expect(imageFormat(Buffer.from("<html>no es imagen</html>"))).toBeNull();
    expect(imageFormat(Buffer.alloc(0))).toBeNull();
  });
});

describe("estimateLines", () => {
  it("cuenta saltos y líneas largas", async () => {
    const { estimateLines } = await import("./format");
    expect(estimateLines("a\nb\nc", 36)).toBe(3);
    expect(estimateLines("x".repeat(73), 36)).toBe(3);
    expect(estimateLines("", 36)).toBe(1);
  });
});
