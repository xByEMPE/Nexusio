import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ getViewer: vi.fn(), signOut: vi.fn(), enabled: true }));

vi.mock("server-only", () => ({}));
vi.mock("@/services/supabase/server", () => ({ createSessionClient: async () => ({ auth: { signOut: m.signOut } }) }));
vi.mock("@/lib/inspections/flag", () => ({ inspectionsEnabled: () => m.enabled }));
vi.mock("@/lib/admin-auth", () => ({ isAdminEmail: (e: string | undefined) => e === "admin@nexus.test" }));
vi.mock("@/lib/auth/viewer", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/viewer")>()),
  getViewer: m.getViewer,
}));

import { resolveActivationDestination, resolveLoginDestination } from "./actions";

const pilotOnly = {
  user: { id: "u1", email: "piloto@cliente.test" },
  platformRole: null,
  memberships: [{ organizationId: "o", role: "client_pilot" }],
};
const client = { ...pilotOnly, memberships: [{ organizationId: "o", role: "client_viewer" }] };
const nobody = { ...pilotOnly, memberships: [] };

beforeEach(() => {
  vi.clearAllMocks();
  m.enabled = true;
  m.signOut.mockResolvedValue({ error: null });
});

describe("resolveLoginDestination (entrada al portal)", () => {
  it("cuenta solo de piloto: sin acceso al portal y cierra la sesión", async () => {
    m.getViewer.mockResolvedValue(pilotOnly);
    expect(await resolveLoginDestination()).toEqual({ error: "forbidden" });
    expect(m.signOut).toHaveBeenCalledTimes(1);
  });
  it("cliente de portal: entra al portal", async () => {
    m.getViewer.mockResolvedValue(client);
    expect(await resolveLoginDestination()).toEqual({ path: "/portal" });
    expect(m.signOut).not.toHaveBeenCalled();
  });
});

describe("resolveActivationDestination (fijar contraseña)", () => {
  it("cuenta solo de piloto: puede activar su contraseña y conserva la sesión", async () => {
    m.getViewer.mockResolvedValue(pilotOnly);
    expect(await resolveActivationDestination()).toEqual({ appOnly: true });
    expect(m.signOut).not.toHaveBeenCalled();
  });
  it("cuenta con acceso al portal: su destino normal", async () => {
    m.getViewer.mockResolvedValue(client);
    expect(await resolveActivationDestination()).toEqual({ path: "/portal" });
  });
  it("cuenta sin rol ni membresía (o perfil inactivo): sin acceso y cierra la sesión", async () => {
    m.getViewer.mockResolvedValue(nobody);
    expect(await resolveActivationDestination()).toEqual({ error: "forbidden" });
    expect(m.signOut).toHaveBeenCalledTimes(1);
  });
  it("sin sesión: sin acceso", async () => {
    m.getViewer.mockResolvedValue(null);
    expect(await resolveActivationDestination()).toEqual({ error: "forbidden" });
  });
  it("con inspecciones apagadas el piloto no activa nada", async () => {
    m.enabled = false;
    m.getViewer.mockResolvedValue(pilotOnly);
    expect(await resolveActivationDestination()).toEqual({ error: "forbidden" });
    expect(m.signOut).toHaveBeenCalledTimes(1);
  });
});
