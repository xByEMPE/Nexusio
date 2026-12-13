import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { logError } = vi.hoisted(() => ({ logError: vi.fn() }));
vi.mock("@/lib/observability/logger", () => ({ createLogger: () => ({ error: logError }) }));

const { requireClient, createSessionClient } = vi.hoisted(() => ({
  requireClient: vi.fn(),
  createSessionClient: vi.fn(),
}));

// notFound() de Next corta la ejecución lanzando; aquí lanza un marcador para comprobarlo.
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/lib/auth/viewer", () => ({ requireClient }));
vi.mock("@/services/supabase/server", () => ({ createSessionClient }));

import { getPortalContext, pickPortalMembership, portalHome, portalNav, portalRoutes, requirePortalManager } from "./access";

/** Cliente de sesión falso: `organizations.select().eq().maybeSingle()` devuelve `result`. */
function sessionWith(result: { data: unknown; error: unknown }) {
  const maybeSingle = vi.fn().mockResolvedValue(result);
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { from, select, eq };
}

const viewerOf = (memberships: { organizationId: string; role: string }[]) => ({
  user: { id: "u1", email: "c@cliente.test" },
  platformRole: null,
  memberships,
});

describe("pickPortalMembership", () => {
  it("prefiere la primera de Gerente aunque haya una de Lector antes", () => {
    expect(
      pickPortalMembership([
        { organizationId: "a", role: "client_viewer" },
        { organizationId: "b", role: "client_manager" },
      ]),
    ).toEqual({ organizationId: "b", role: "client_manager" });
  });

  it("sin Gerente usa la primera de Lector", () => {
    expect(
      pickPortalMembership([
        { organizationId: "p", role: "client_pilot" },
        { organizationId: "a", role: "client_viewer" },
        { organizationId: "c", role: "client_viewer" },
      ]),
    ).toEqual({ organizationId: "a", role: "client_viewer" });
  });

  it("solo piloto (o nada) → null", () => {
    expect(pickPortalMembership([{ organizationId: "p", role: "client_pilot" }])).toBeNull();
    expect(pickPortalMembership([])).toBeNull();
  });
});

describe("portalNav", () => {
  it("Gerente «app + plataforma»: Mis proyectos · Créditos · Personal · Equipos", () => {
    const nav = portalNav({ role: "client_manager", serviceMode: "full_platform" });
    expect(nav.map((i) => i.label)).toEqual(["Mis proyectos", "Créditos", "Personal", "Equipos"]);
    expect(nav.map((i) => i.href)).toEqual([portalRoutes.home, portalRoutes.credits, portalRoutes.pilots, portalRoutes.equipment]);
  });

  it("Gerente «solo apps»: sin Mis proyectos", () => {
    expect(portalNav({ role: "client_manager", serviceMode: "app_only" }).map((i) => i.label)).toEqual(["Créditos", "Personal", "Equipos"]);
  });

  it("Lector: sin menú", () => {
    expect(portalNav({ role: "client_viewer", serviceMode: "full_platform" })).toEqual([]);
    expect(portalNav({ role: "client_viewer", serviceMode: "app_only" })).toEqual([]);
  });
});

describe("portalHome", () => {
  it("Gerente «solo apps» empieza en Créditos; el resto en /portal", () => {
    expect(portalHome({ role: "client_manager", serviceMode: "app_only" })).toBe("/portal/creditos");
    expect(portalHome({ role: "client_manager", serviceMode: "full_platform" })).toBe("/portal");
    expect(portalHome({ role: "client_viewer", serviceMode: "app_only" })).toBe("/portal");
    expect(portalHome({ role: "client_viewer", serviceMode: "full_platform" })).toBe("/portal");
  });
});

describe("getPortalContext", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lee el tipo de contrato de la organización elegida", async () => {
    const sb = sessionWith({ data: { service_mode: "app_only" }, error: null });
    createSessionClient.mockResolvedValue(sb);
    const ctx = await getPortalContext(viewerOf([{ organizationId: "org-a", role: "client_manager" }]) as never);
    expect(ctx).toEqual({ orgId: "org-a", role: "client_manager", serviceMode: "app_only" });
    expect(sb.from).toHaveBeenCalledWith("organizations");
    expect(sb.eq).toHaveBeenCalledWith("id", "org-a");
  });

  it("sin membresía de portal → null sin consultar", async () => {
    const ctx = await getPortalContext(viewerOf([{ organizationId: "p", role: "client_pilot" }]) as never);
    expect(ctx).toBeNull();
    expect(createSessionClient).not.toHaveBeenCalled();
  });

  it("error de la consulta de organizations → null y registra portal.context_failed", async () => {
    createSessionClient.mockResolvedValue(sessionWith({ data: null, error: { code: "XX000", message: "x" } }));
    expect(await getPortalContext(viewerOf([{ organizationId: "o9", role: "client_manager" }]) as never)).toBeNull();
    expect(logError).toHaveBeenCalledWith("portal.context_failed", { code: "XX000" });
  });

  it("sin cliente de sesión → null y registra portal.no_session_client", async () => {
    createSessionClient.mockResolvedValue(null);
    expect(await getPortalContext(viewerOf([{ organizationId: "o8", role: "client_manager" }]) as never)).toBeNull();
    expect(logError).toHaveBeenCalledWith("portal.no_session_client");
  });

  it("error de la base, fila ausente o sin cliente de sesión → null", async () => {
    createSessionClient.mockResolvedValue(sessionWith({ data: null, error: { message: "x" } }));
    expect(await getPortalContext(viewerOf([{ organizationId: "o1", role: "client_manager" }]) as never)).toBeNull();
    createSessionClient.mockResolvedValue(sessionWith({ data: null, error: null }));
    expect(await getPortalContext(viewerOf([{ organizationId: "o2", role: "client_manager" }]) as never)).toBeNull();
    createSessionClient.mockResolvedValue(null);
    expect(await getPortalContext(viewerOf([{ organizationId: "o3", role: "client_manager" }]) as never)).toBeNull();
  });
});

describe("requirePortalManager", () => {
  beforeEach(() => vi.clearAllMocks());

  it("Lector → 404", async () => {
    requireClient.mockResolvedValue(viewerOf([{ organizationId: "org-l", role: "client_viewer" }]));
    createSessionClient.mockResolvedValue(sessionWith({ data: { service_mode: "full_platform" }, error: null }));
    await expect(requirePortalManager()).rejects.toThrow("NOT_FOUND");
  });

  it("sin contexto (fallo de la base) → 404", async () => {
    requireClient.mockResolvedValue(viewerOf([{ organizationId: "org-x", role: "client_manager" }]));
    createSessionClient.mockResolvedValue(sessionWith({ data: null, error: { message: "x" } }));
    await expect(requirePortalManager()).rejects.toThrow("NOT_FOUND");
  });

  it("Gerente → devuelve viewer y contexto", async () => {
    const viewer = viewerOf([{ organizationId: "org-g", role: "client_manager" }]);
    requireClient.mockResolvedValue(viewer);
    createSessionClient.mockResolvedValue(sessionWith({ data: { service_mode: "app_only" }, error: null }));
    await expect(requirePortalManager()).resolves.toEqual({
      viewer,
      ctx: { orgId: "org-g", role: "client_manager", serviceMode: "app_only" },
    });
  });
});
