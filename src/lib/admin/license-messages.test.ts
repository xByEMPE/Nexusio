import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/inspections/admin-action", () => ({
  dbErrorMessage: (_e: unknown, fb: string) => `db:${fb}`,
}));

const { licenseErrorMessage } = await import("./license-messages");

describe("licenseErrorMessage", () => {
  it.each([
    [{ code: "P0001", message: "controller_limit" }, "Sube el número de controles o quita otro primero"],
    [{ code: "P0001", message: "lease_not_forfeited" }, "Este lote ya se devolvió o ya no está perdido."],
    [{ code: "P0001", message: "usage_not_reserved" }, "Esa turbina ya no está reservada."],
    [{ code: "P0002", message: "controller_not_found" }, "El control ya no existe."],
    [{ code: "23514", message: "new row violates check constraint" }, "Revisa los valores: máquinas y controles mayores a 0, lote entre 1 y 100."],
  ])("%o → texto fijo", (error, text) => {
    expect(licenseErrorMessage(error, "No se pudo.")).toBe(text);
  });

  it("cualquier otro error: delega en dbErrorMessage con el texto de respaldo", () => {
    expect(licenseErrorMessage({ code: "XX000", message: "boom" }, "No se pudo.")).toBe("db:No se pudo.");
    expect(licenseErrorMessage(null, "No se pudo.")).toBe("db:No se pudo.");
  });
});
