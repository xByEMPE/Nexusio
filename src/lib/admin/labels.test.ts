import { describe, expect, it } from "vitest";
import { LICENSE_STATUS_LABEL, PACKAGE_LABEL, SERVICE_MODE_LABEL, formatFlightTime } from "./labels";

describe("formatFlightTime", () => {
  it("horas y minutos", () => {
    expect(formatFlightTime(51600)).toBe("14 h 20 min");
  });
  it("solo minutos", () => {
    expect(formatFlightTime(2700)).toBe("45 min");
  });
  it("cero", () => {
    expect(formatFlightTime(0)).toBe("0 min");
  });
  it("horas exactas conservan los minutos en cero", () => {
    expect(formatFlightTime(7200)).toBe("2 h 0 min");
  });
  it("valores no válidos o negativos cuentan como cero", () => {
    expect(formatFlightTime(-5)).toBe("0 min");
    expect(formatFlightTime(Number.NaN)).toBe("0 min");
  });
});

describe("etiquetas", () => {
  it("tipo de contrato", () => {
    expect(SERVICE_MODE_LABEL).toEqual({ app_only: "Solo apps", full_platform: "App + plataforma" });
  });
  it("estado de licencia", () => {
    expect(LICENSE_STATUS_LABEL).toEqual({ active: "Activa", suspended: "Suspendida", finished: "Terminada" });
  });
  it("paquete", () => {
    expect(PACKAGE_LABEL).toEqual({ a_three_stop: "A · Three stop", a_one_stop: "A · One stop", b_integral: "B · Integral" });
  });
});
