import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { requireClient, createSessionClient } = vi.hoisted(() => ({
  requireClient: vi.fn(),
  createSessionClient: vi.fn(),
}));

// notFound()/redirect() de Next cortan la ejecución lanzando; aquí lanzan un marcador para comprobarlo.
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("@/lib/auth/viewer", () => ({ requireClient }));
vi.mock("@/lib/inspections/flag", () => ({ assertInspectionsEnabled: () => {}, inspectionsEnabled: () => true }));
vi.mock("@/services/supabase/server", () => ({ createSessionClient }));
vi.mock("@/app/portal/actions", () => ({ portalSignOut: vi.fn() }));
vi.mock("@/services/inspections/map-data", () => ({ loadProjectMap: vi.fn().mockResolvedValue([]) }));
vi.mock("@/components/inspections/map/ParkMapLoader", () => ({ ParkMapLoader: () => null }));

import PortalHomePage from "./page";
import PortalProjectPage from "./proyectos/[id]/page";

const ID = "11111111-1111-4111-8111-111111111111";

/**
 * Cliente de sesión falso. `organizations` devuelve el tipo de contrato; `projects` lo que diga `projects`
 * (lista para /portal, `maybeSingle` para la ficha). Registra qué tablas se consultaron.
 */
function session(serviceMode: "app_only" | "full_platform", project: unknown = null) {
  const tables: string[] = [];
  const chain = (result: unknown) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order"]) q[m] = () => q;
    q.maybeSingle = () => Promise.resolve(result);
    q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
    return q;
  };
  return {
    tables,
    from: (t: string) => {
      tables.push(t);
      if (t === "organizations") return chain({ data: { service_mode: serviceMode }, error: null });
      return chain({ data: project, error: null });
    },
  };
}

const viewer = (role: string) => ({
  user: { id: "u1", email: "c@cliente.test" },
  platformRole: null,
  memberships: [{ organizationId: "org-1", role }],
});

describe("portal: Gerente «solo apps»", () => {
  beforeEach(() => vi.clearAllMocks());

  it("/portal redirige a Créditos sin leer proyectos", async () => {
    const sb = session("app_only");
    requireClient.mockResolvedValue(viewer("client_manager"));
    createSessionClient.mockResolvedValue(sb);
    await expect(PortalHomePage()).rejects.toThrow("REDIRECT:/portal/creditos");
    expect(sb.tables).not.toContain("projects");
  });

  it("un proyecto guardado en favoritos da 404 (la base ya no lo devuelve)", async () => {
    requireClient.mockResolvedValue(viewer("client_manager"));
    createSessionClient.mockResolvedValue(session("app_only", null));
    await expect(PortalProjectPage({ params: Promise.resolve({ id: ID }) })).rejects.toThrow("NOT_FOUND");
  });
});

describe("portal: Gerente «app + plataforma» y Lector", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(["client_manager", "client_viewer"])("%s: /portal muestra Mis proyectos", async (role) => {
    const sb = session("full_platform");
    requireClient.mockResolvedValue(viewer(role));
    createSessionClient.mockResolvedValue(sb);
    await expect(PortalHomePage()).resolves.toBeTruthy();
    expect(sb.tables).toContain("projects");
  });

  it("Lector de un cliente «solo apps»: /portal no redirige (sin menú, sin proyectos)", async () => {
    const sb = session("app_only");
    requireClient.mockResolvedValue(viewer("client_viewer"));
    createSessionClient.mockResolvedValue(sb);
    await expect(PortalHomePage()).resolves.toBeTruthy();
  });
});
