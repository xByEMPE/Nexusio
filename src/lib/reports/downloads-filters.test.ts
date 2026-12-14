import { describe, expect, it } from "vitest";
import { clampPage, formatMexicoDateTime, parseDownloadFilters } from "./downloads-filters";

describe("clampPage", () => {
  it("una página fuera de rango va a la última; sin filas, la 1", () => {
    expect(clampPage(9, 120, 50)).toBe(3);
    expect(clampPage(3, 120, 50)).toBe(3);
    expect(clampPage(2, 120, 50)).toBe(2);
    expect(clampPage(5, 0, 50)).toBe(1);
    expect(clampPage(1, 0, 50)).toBe(1);
  });
});

describe("parseDownloadFilters", () => {
  it("ignora valores inválidos y usa la página 1", () => {
    expect(parseDownloadFilters({ proyecto: "x", usuario: "y", desde: "2026-02-31", hasta: "no", pagina: "0" })).toEqual({
      project: undefined,
      user: undefined,
      from: undefined,
      to: undefined,
      page: 1,
    });
  });
  it("acepta uuid, fechas válidas y página", () => {
    const id = "6f1b8c1e-2b8e-4a53-9d5d-5b1d2f6f7a10";
    const f = parseDownloadFilters({ proyecto: id, desde: "2026-12-01", hasta: "2026-12-14", pagina: "3" });
    expect(f).toMatchObject({ project: id, from: "2026-12-01", to: "2026-12-14", page: 3 });
  });
});

describe("formatMexicoDateTime", () => {
  it("muestra la hora de la Ciudad de México", () => {
    expect(formatMexicoDateTime("2026-12-14T02:30:00Z")).toMatch(/13 dic/);
  });
});
