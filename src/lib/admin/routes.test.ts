import { describe, expect, it } from "vitest";
import { adminRoutes, LEGACY_ADMIN_REDIRECTS } from "./routes";

describe("adminRoutes", () => {
  it("project tab routes", () => {
    expect(adminRoutes.project("p1")).toBe("/admin/proyectos/p1");
    expect(adminRoutes.project("p1", "licencia")).toBe("/admin/proyectos/p1/licencia");
    expect(adminRoutes.client("c1", "personal")).toBe("/admin/clientes/c1/personal");
  });
  it("inspection and park routes", () => {
    expect(adminRoutes.inspection("p1", "i1")).toBe("/admin/proyectos/p1/inspecciones/i1");
    expect(adminRoutes.park("s1")).toBe("/admin/parques/s1");
    expect(adminRoutes.client("c1")).toBe("/admin/clientes/c1");
  });
  it("reports tabs", () => {
    expect(adminRoutes.reports).toBe("/admin/reportes");
    expect(adminRoutes.reportsTranslations).toBe("/admin/reportes/traducciones");
  });
  it("old paths redirect to their new equivalent", () => {
    const m = Object.fromEntries(LEGACY_ADMIN_REDIRECTS.map((r) => [r.source, r.destination]));
    expect(m["/admin/inspecciones"]).toBe("/admin/clientes");
    expect(m["/admin/inspecciones/organizaciones/:path*"]).toBe("/admin/clientes/:path*");
    expect(m["/admin/inspecciones/proyectos/:path*"]).toBe("/admin/proyectos/:path*");
    expect(m["/admin/inspecciones/sitios/:path*"]).toBe("/admin/parques/:path*");
    expect(m["/admin/inspecciones/usuarios"]).toBe("/admin/equipo");
    expect(m["/admin/inspecciones/cambios"]).toBe("/admin/cambios");
    expect(LEGACY_ADMIN_REDIRECTS.every((r) => r.permanent)).toBe(true);
  });
});
