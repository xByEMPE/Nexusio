import { describe, expect, it } from "vitest";
import { adminRoutes } from "@/lib/admin/routes";
import { visibleNavItems } from "./admin-nav-items";

const labels = (isAdmin: boolean, showRequests: boolean) => visibleNavItems(isAdmin, showRequests).map((i) => i.label);

describe("visibleNavItems", () => {
  it("el dueño (showRequests) ve Solicitudes y Registro de cambios", () => {
    expect(labels(true, true)).toEqual(["Clientes", "Proyectos", "Parques", "Equipo NEXUS", "Reportes", "Solicitudes", "Registro de cambios"]);
  });

  it("un admin que no es el dueño no ve Solicitudes ni Registro de cambios", () => {
    expect(labels(true, false)).toEqual(["Clientes", "Proyectos", "Parques", "Equipo NEXUS", "Reportes"]);
  });

  it("un técnico no ve Registro de cambios ni lo de admin", () => {
    const items = visibleNavItems(false, false);
    expect(items.map((i) => i.label)).toEqual(["Clientes", "Proyectos", "Reportes"]);
    expect(items.some((i) => i.href === adminRoutes.changes)).toBe(false);
  });
});
