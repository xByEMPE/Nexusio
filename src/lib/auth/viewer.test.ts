import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { adminGateRedirect, homePathFor, isAppOnlyAccount, portalMemberships } from "./viewer";

describe("homePathFor", () => {
  it("administración por correo sin rol de plataforma entra al panel de solicitudes", () => {
    expect(homePathFor({ platformRole: null, memberships: [], isAdminEmail: true }, true)).toBe("/admin");
  });
  it("admin y técnico entran a inspecciones", () => {
    expect(homePathFor({ platformRole: "admin", memberships: [], isAdminEmail: false }, true)).toBe("/admin/inspecciones");
    expect(homePathFor({ platformRole: "technician", memberships: [], isAdminEmail: false }, true)).toBe("/admin/inspecciones");
  });
  it("service no tiene acceso", () => {
    expect(homePathFor({ platformRole: "service", memberships: [], isAdminEmail: false }, true)).toBeNull();
  });
  it("service sin acceso aunque tenga membresías", () => {
    expect(
      homePathFor({ platformRole: "service", memberships: [{ organizationId: "o", role: "client_viewer" }], isAdminEmail: false }, true),
    ).toBeNull();
  });
  it("cliente con membresía entra al portal", () => {
    expect(
      homePathFor({ platformRole: null, memberships: [{ organizationId: "o", role: "client_viewer" }], isAdminEmail: false }, true),
    ).toBe("/portal");
  });
  it("sin rol ni membresía no tiene acceso", () => {
    expect(homePathFor({ platformRole: null, memberships: [], isAdminEmail: false }, true)).toBeNull();
  });
  it("con inspecciones desactivadas solo queda el panel de solicitudes", () => {
    expect(homePathFor({ platformRole: "technician", memberships: [], isAdminEmail: true }, false)).toBe("/admin");
    expect(
      homePathFor({ platformRole: null, memberships: [{ organizationId: "o", role: "client_manager" }], isAdminEmail: false }, false),
    ).toBeNull();
  });
  it("cuenta solo de piloto no entra al portal", () => {
    expect(
      homePathFor({ platformRole: null, memberships: [{ organizationId: "o", role: "client_pilot" }], isAdminEmail: false }, true),
    ).toBeNull();
  });
  it("piloto y lector a la vez sí entra al portal", () => {
    expect(
      homePathFor(
        {
          platformRole: null,
          memberships: [
            { organizationId: "o", role: "client_pilot" },
            { organizationId: "o2", role: "client_viewer" },
          ],
          isAdminEmail: false,
        },
        true,
      ),
    ).toBe("/portal");
  });
});

describe("portalMemberships", () => {
  it("descarta las membresías de piloto", () => {
    const viewer = { organizationId: "o2", role: "client_viewer" as const };
    expect(portalMemberships([{ organizationId: "o", role: "client_pilot" }, viewer])).toEqual([viewer]);
  });
});

describe("isAppOnlyAccount", () => {
  const pilot = { organizationId: "o", role: "client_pilot" as const };
  it("cuenta solo de piloto (perfil activo, sin rol de plataforma): sí", () => {
    expect(isAppOnlyAccount({ platformRole: null, memberships: [pilot] })).toBe(true);
    expect(isAppOnlyAccount({ platformRole: null, memberships: [pilot, { organizationId: "o2", role: "client_pilot" }] })).toBe(true);
  });
  it("piloto que además tiene membresía de portal: no (entra al portal)", () => {
    expect(isAppOnlyAccount({ platformRole: null, memberships: [pilot, { organizationId: "o2", role: "client_viewer" }] })).toBe(false);
  });
  it("sin membresías (también perfil inactivo: la RLS no las devuelve): no", () => {
    expect(isAppOnlyAccount({ platformRole: null, memberships: [] })).toBe(false);
  });
  it("cliente de portal o personal de NEXUS: no", () => {
    expect(isAppOnlyAccount({ platformRole: null, memberships: [{ organizationId: "o", role: "client_manager" }] })).toBe(false);
    expect(isAppOnlyAccount({ platformRole: "technician", memberships: [] })).toBe(false);
    expect(isAppOnlyAccount({ platformRole: "service", memberships: [pilot] })).toBe(false);
  });
  it("la cuenta solo de piloto sigue sin portal", () => {
    expect(homePathFor({ platformRole: null, memberships: [pilot], isAdminEmail: false }, true)).toBeNull();
  });
});

describe("adminGateRedirect", () => {
  it("admin pasa", () => {
    expect(adminGateRedirect("admin")).toBeNull();
  });
  it("técnico vuelve al inicio de inspecciones", () => {
    expect(adminGateRedirect("technician")).toBe("/admin/inspecciones");
  });
  it("cualquier otro rol o sin rol no entra", () => {
    expect(adminGateRedirect("service")).toBe("/admin/login?error=forbidden");
    expect(adminGateRedirect(null)).toBe("/admin/login?error=forbidden");
  });
});
