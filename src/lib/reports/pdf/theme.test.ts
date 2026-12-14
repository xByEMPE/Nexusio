import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COLORS, onSeverity, registerReportFonts } from "./theme";

// Archivo propio: el estado «fuentes registradas» es del módulo y vitest aísla cada archivo.
describe("registerReportFonts", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sin la carpeta de fuentes lanza un error claro con la ruta, y el siguiente intento reintenta", () => {
    const realCwd = process.cwd();
    const empty = mkdtempSync(path.join(tmpdir(), "nexus-fonts-"));
    vi.spyOn(process, "cwd").mockReturnValue(empty);
    expect(() => registerReportFonts()).toThrow(
      new RegExp(`no encontrada: .*${path.join("public", "fonts", "reportes", "Geist-Regular.ttf").replace(/\\/g, "\\\\")}`),
    );
    vi.spyOn(process, "cwd").mockReturnValue(realCwd);
    expect(() => registerReportFonts()).not.toThrow();
  });
});

describe("onSeverity", () => {
  it("texto oscuro sobre las Cat 1, 3 y 4; blanco sobre las 2 y 5", () => {
    expect([1, 2, 3, 4, 5].map((n) => onSeverity(n as 1 | 2 | 3 | 4 | 5))).toEqual([
      COLORS.ink, COLORS.white, COLORS.ink, COLORS.ink, COLORS.white,
    ]);
  });
});
