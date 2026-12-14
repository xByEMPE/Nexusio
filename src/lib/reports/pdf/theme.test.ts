import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerReportFonts } from "./theme";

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
