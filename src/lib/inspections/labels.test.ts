import { describe, expect, it } from "vitest";
import { INSPECTION_METHOD_LABEL, inspectionKindText } from "./labels";

describe("inspectionKindText", () => {
  it("sin método (inspecciones existentes): solo el tipo, como siempre", () => {
    expect(inspectionKindText("wind_blade", null)).toBe("Palas");
    expect(inspectionKindText("wind_blade", undefined)).toBe("Palas");
    expect(inspectionKindText("solar", "valor-desconocido")).toBe("Solar");
  });
  it("con método: el tipo y la etiqueta", () => {
    expect(INSPECTION_METHOD_LABEL).toEqual({ standard: "Standard", single_stop: "Single Stop" });
    expect(inspectionKindText("wind_blade", "single_stop")).toBe("Palas · Single Stop");
    expect(inspectionKindText("wind_blade", "standard")).toBe("Palas · Standard");
  });
});
