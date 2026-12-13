import { describe, expect, it } from "vitest";
import { canReopenUpload, closedLabel, closureErrorMessage, parseRequiredBlades } from "./upload-closure";

describe("parseRequiredBlades", () => {
  it("lee A y C", () => {
    const fd = new FormData();
    fd.set("blade_A", "on");
    fd.set("blade_C", "on");
    expect(parseRequiredBlades(fd)).toEqual(["A", "C"]);
  });
  it("sin casillas devuelve null", () => {
    expect(parseRequiredBlades(new FormData())).toBeNull();
  });
});

describe("closedLabel", () => {
  it("usa la fecha de Ciudad de México", () => {
    expect(closedLabel("2026-12-14T03:00:00Z")).toBe("Carga cerrada el 13/12/2026");
  });
});

describe("closureErrorMessage", () => {
  it("traduce los casos", () => {
    expect(closureErrorMessage("not_allowed")).toBe("No tienes permiso para cambiar este proyecto.");
    expect(closureErrorMessage("inspection_deleting")).toBe("La inspección se está eliminando.");
    expect(closureErrorMessage("invalid_blades")).toBe("Marca al menos una pala.");
    expect(closureErrorMessage("otro")).toBe("No fue posible guardar el cambio.");
    expect(closureErrorMessage(undefined)).toBe("No fue posible guardar el cambio.");
  });
});

describe("canReopenUpload", () => {
  const closedAt = "2026-12-14T03:00:00Z";
  it("cerrada, sin aprobar y con permiso: se ofrece", () => {
    expect(canReopenUpload({ closedAt, status: "in_review", canEdit: true })).toBe(true);
  });
  it("aprobada: no se ofrece", () => {
    expect(canReopenUpload({ closedAt, status: "approved", canEdit: true })).toBe(false);
  });
  it("abierta: no se ofrece", () => {
    expect(canReopenUpload({ closedAt: undefined, status: "captured", canEdit: true })).toBe(false);
  });
  it("sin permiso: no se ofrece", () => {
    expect(canReopenUpload({ closedAt, status: "captured", canEdit: false })).toBe(false);
  });
});
