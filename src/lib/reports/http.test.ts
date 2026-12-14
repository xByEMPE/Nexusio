import { describe, expect, it } from "vitest";
import { contentDisposition, danoLoginPath, danoTarget, parseReportQuery } from "./http";

describe("parseReportQuery", () => {
  const q = (s: string) => parseReportQuery(new URLSearchParams(s));
  it("por defecto es y pdf", () => {
    expect(q("")).toEqual({ lang: "es", format: "pdf" });
  });
  it("acepta en/xlsx", () => {
    expect(q("lang=en&format=xlsx")).toEqual({ lang: "en", format: "xlsx" });
  });
  it("valores inválidos → null (400)", () => {
    expect(q("lang=fr")).toBeNull();
    expect(q("format=docx")).toBeNull();
    expect(q("lang=")).toBeNull();
    expect(q("lang=ES")).toBeNull();
  });
});

describe("contentDisposition", () => {
  it("attachment con filename ASCII y filename* UTF-8", () => {
    expect(contentDisposition("Reporte_ZOPILOAPAN-45-ABC123_ES.pdf")).toBe(
      "attachment; filename=\"Reporte_ZOPILOAPAN-45-ABC123_ES.pdf\"; filename*=UTF-8''Reporte_ZOPILOAPAN-45-ABC123_ES.pdf",
    );
  });
  it("acentos y caracteres raros: ASCII sin acentos y codificado RFC 5987", () => {
    const h = contentDisposition("Reporte_PEÑA(1)'X\"_EN.xlsx");
    expect(h).toBe("attachment; filename=\"Reporte_PENA_1__X__EN.xlsx\"; filename*=UTF-8''Reporte_PE%C3%91A%281%29%27X%22_EN.xlsx");
  });
});

describe("danoTarget", () => {
  const f = { id: "f1", project_id: "p1", inspection_id: "i1", capture_id: "c1" };
  it("staff → visor de admin con dano y foto", () => {
    expect(danoTarget(f, "admin")).toBe("/admin/proyectos/p1/inspecciones/i1/visor?dano=f1&foto=c1");
    expect(danoTarget(f, "technician")).toBe("/admin/proyectos/p1/inspecciones/i1/visor?dano=f1&foto=c1");
  });
  it("cliente → visor del portal", () => {
    expect(danoTarget(f, null)).toBe("/portal/proyectos/p1/inspecciones/i1/visor?dano=f1&foto=c1");
  });
  it("otros roles de plataforma (servicio) no entran a /admin: visor del portal", () => {
    expect(danoTarget(f, "service")).toBe("/portal/proyectos/p1/inspecciones/i1/visor?dano=f1&foto=c1");
    expect(danoTarget(f, "otro")).toBe("/portal/proyectos/p1/inspecciones/i1/visor?dano=f1&foto=c1");
  });
  it("daño sobre reconstrucción: solo dano", () => {
    expect(danoTarget({ ...f, capture_id: null }, null)).toBe("/portal/proyectos/p1/inspecciones/i1/visor?dano=f1");
  });
});

describe("danoLoginPath", () => {
  it("login del portal con next de vuelta a la ruta neutra", () => {
    expect(danoLoginPath("f1")).toBe("/portal/login?next=%2Fr%2Fdano%2Ff1");
  });
});
