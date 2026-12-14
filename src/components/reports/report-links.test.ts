import { describe, expect, it } from "vitest";
import { filenameFromContentDisposition, reportUrl, unconfirmedNotice, versionLabel } from "./report-links";

describe("versionLabel", () => {
  it("6 primeros caracteres de la huella en mayúsculas (como el final del ID de reporte); sin huella, guion", () => {
    expect(versionLabel("ab12cdef9876")).toBe("AB12CD");
    expect(versionLabel(null)).toBe("—");
    expect(versionLabel(undefined)).toBe("—");
  });
});

describe("reportUrl", () => {
  it("arma la ruta de descarga", () => {
    expect(reportUrl("abc", "es", "pdf")).toBe("/api/reportes/abc?lang=es&format=pdf");
    expect(reportUrl("abc", "en", "xlsx")).toBe("/api/reportes/abc?lang=en&format=xlsx");
  });
});

describe("unconfirmedNotice", () => {
  it("devuelve null sin daños sin confirmar", () => {
    expect(unconfirmedNotice(0)).toBeNull();
    expect(unconfirmedNotice(-1)).toBeNull();
  });
  it("singular y plural", () => {
    expect(unconfirmedNotice(1)).toBe("1 daño sin confirmar no aparecerá en el reporte.");
    expect(unconfirmedNotice(3)).toBe("3 daños sin confirmar no aparecerán en el reporte.");
  });
});

describe("filenameFromContentDisposition", () => {
  it("prefiere filename* y decodifica UTF-8", () => {
    const h = `attachment; filename="Reporte A.pdf"; filename*=UTF-8''Reporte%20Pe%C3%B1a.pdf`;
    expect(filenameFromContentDisposition(h)).toBe("Reporte Peña.pdf");
  });
  it("usa filename entre comillas", () => {
    expect(filenameFromContentDisposition(`attachment; filename="R 1.xlsx"`)).toBe("R 1.xlsx");
  });
  it("usa filename sin comillas", () => {
    expect(filenameFromContentDisposition("attachment; filename=R1.pdf")).toBe("R1.pdf");
  });
  it("cae al valor por defecto", () => {
    expect(filenameFromContentDisposition(null)).toBe("Reporte.pdf");
    expect(filenameFromContentDisposition("attachment")).toBe("Reporte.pdf");
    expect(filenameFromContentDisposition("attachment", "X.xlsx")).toBe("X.xlsx");
  });
  it("ignora filename* mal codificado y usa filename", () => {
    expect(filenameFromContentDisposition(`attachment; filename="ok.pdf"; filename*=UTF-8''%E0%A4%A`)).toBe("ok.pdf");
  });
});
