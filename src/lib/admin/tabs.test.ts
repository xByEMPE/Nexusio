import { describe, expect, it } from "vitest";
import { activeTab } from "./tabs";

const tabs = [
  { href: "/admin/clientes/c1", label: "Resumen" },
  { href: "/admin/clientes/c1/proyectos", label: "Proyectos" },
  { href: "/admin/clientes/c1/licencias", label: "Licencias" },
];

describe("activeTab", () => {
  it("la base solo queda activa en su propia ruta", () => {
    expect(activeTab("/admin/clientes/c1", tabs)?.label).toBe("Resumen");
  });
  it("una pestaña hermana gana a la base (coincidencia más larga)", () => {
    expect(activeTab("/admin/clientes/c1/licencias", tabs)?.label).toBe("Licencias");
  });
  it("las subrutas mantienen activa su pestaña", () => {
    expect(activeTab("/admin/clientes/c1/proyectos/nuevo", tabs)?.label).toBe("Proyectos");
  });
  it("un prefijo sin barra no cuenta como coincidencia", () => {
    expect(activeTab("/admin/clientes/c1/licenciasx", tabs)?.label).toBe("Resumen");
    expect(activeTab("/admin/clientes/c10", tabs)).toBeUndefined();
  });
  it("sin pestañas no hay activa", () => {
    expect(activeTab("/admin/clientes/c1", [])).toBeUndefined();
  });
});
