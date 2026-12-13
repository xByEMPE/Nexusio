import { describe, expect, it } from "vitest";
import { contractMachinesMax, machineCapErrorMessage, machineCapMessage, machinesText } from "./license-rules";

describe("machineCapMessage", () => {
  it("machines_over_project con tope 60", () => {
    expect(machineCapMessage("machines_over_project", 60)).toBe("El proyecto tiene 60 máquinas en sus parques; no se pueden contratar más.");
  });
  it("machines_over_project con tope 0: ligar un parque", () => {
    expect(machineCapMessage("machines_over_project", 0)).toBe("Liga primero un parque al proyecto.");
  });
  it("machines_under_license: parque por defecto, turbina si se pide", () => {
    expect(machineCapMessage("machines_under_license", 60)).toBe(
      "La licencia de este proyecto cuenta 60 máquinas; bájala antes de quitar este parque.",
    );
    expect(machineCapMessage("machines_under_license", 60, "turbine")).toBe(
      "La licencia de este proyecto cuenta 60 máquinas; bájala antes de quitar esta turbina.",
    );
  });
  it("otro código: null", () => {
    expect(machineCapMessage("controller_limit", 3)).toBeNull();
  });
});

describe("machineCapErrorMessage", () => {
  it("N sale de details", () => {
    expect(machineCapErrorMessage({ code: "P0001", message: "machines_under_license", details: "12" })).toBe(
      "La licencia de este proyecto cuenta 12 máquinas; bájala antes de quitar este parque.",
    );
  });
  it("sin details: usa el N de respaldo; sin respaldo, null", () => {
    const e = { code: "P0001", message: "machines_over_project" };
    expect(machineCapErrorMessage(e, "park", 7)).toBe("El proyecto tiene 7 máquinas en sus parques; no se pueden contratar más.");
    expect(machineCapErrorMessage(e)).toBeNull();
  });
  it("otro código de Postgres o de mensaje: null", () => {
    expect(machineCapErrorMessage({ code: "23514", message: "machines_over_project", details: "1" })).toBeNull();
    expect(machineCapErrorMessage({ code: "P0001", message: "controller_limit", details: "1" })).toBeNull();
    expect(machineCapErrorMessage(null)).toBeNull();
  });
});

describe("plural y máximo del contrato", () => {
  it("plural: una máquina", () => {
    expect(machineCapMessage("machines_over_project", 1)).toBe("El proyecto tiene 1 máquina en sus parques; no se pueden contratar más.");
    expect(machineCapMessage("machines_under_license", 1)).toBe("La licencia de este proyecto cuenta 1 máquina; bájala antes de quitar este parque.");
    expect(machinesText(2)).toBe("2 máquinas");
  });
  it("máximo del formulario: nunca por debajo de lo ya contratado", () => {
    expect(contractMachinesMax(10, 14)).toBe(14);
    expect(contractMachinesMax(10, 4)).toBe(10);
    expect(contractMachinesMax(null, 4)).toBeUndefined();
    expect(contractMachinesMax(0, null)).toBe(0);
  });
});
