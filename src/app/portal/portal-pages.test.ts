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

/* ───────────── Créditos, Personal y Equipos (solo Gerente) ───────────── */

const { getPortalCredits, getPortalPilots, getPortalEquipment } = vi.hoisted(() => ({
  getPortalCredits: vi.fn(),
  getPortalPilots: vi.fn(),
  getPortalEquipment: vi.fn(),
}));
vi.mock("@/lib/portal/client-data", () => ({ getPortalCredits, getPortalPilots, getPortalEquipment }));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import CreditsPage from "./creditos/page";
import PilotsPage from "./personal/page";
import EquipmentPage from "./equipos/page";
import { creditStateLabel } from "@/lib/portal/labels";

const html = async (page: () => Promise<ReactElement>) => renderToStaticMarkup(await page());

/** Texto visible sin etiquetas (para buscar frases que cruzan elementos). */
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

function asManager(serviceMode: "app_only" | "full_platform" = "full_platform") {
  requireClient.mockResolvedValue(viewer("client_manager"));
  createSessionClient.mockResolvedValue(session(serviceMode));
}

describe("portal: secciones del Gerente", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["Créditos", CreditsPage],
    ["Personal", PilotsPage],
    ["Equipos", EquipmentPage],
  ] as const)("Lector en %s → 404 sin consultar datos", async (_name, Page) => {
    requireClient.mockResolvedValue(viewer("client_viewer"));
    createSessionClient.mockResolvedValue(session("full_platform"));
    await expect(Page()).rejects.toThrow("NOT_FOUND");
    expect(getPortalCredits).not.toHaveBeenCalled();
    expect(getPortalPilots).not.toHaveBeenCalled();
    expect(getPortalEquipment).not.toHaveBeenCalled();
  });

  it("creditStateLabel: estado de la licencia o «sin licencia»", () => {
    expect(creditStateLabel(null)).toBe("sin licencia");
    expect(creditStateLabel({ status: "active" })).toBe("activa");
    expect(creditStateLabel({ status: "suspended" })).toBe("suspendida");
    expect(creditStateLabel({ status: "finished" })).toBe("terminada");
  });

  it("Créditos: cifra de disponibles en licencias activas, tabla por proyecto y «sin licencia»", async () => {
    asManager();
    getPortalCredits.mockResolvedValue({
      status: "ok",
      data: {
        projects: [
          { project_id: "p1", name: "Parque Norte", license: { package: "b_integral", status: "active" }, contracted: 40, confirmed: 12, available: 28 },
          { project_id: "p2", name: "Parque Sur", license: null, contracted: 0, confirmed: 0, available: 0 },
          { project_id: "p3", name: "Parque Este", license: { package: "a_one_stop", status: "finished" }, contracted: 10, confirmed: 10, available: 0 },
        ],
        available_active: 28,
      },
    });
    const out = await html(CreditsPage);
    const t = text(out);
    expect(getPortalCredits).toHaveBeenCalledWith("org-1");
    expect(t).toContain("Disponibles en licencias activas");
    expect(out).toMatch(/>28</);
    for (const h of ["Proyecto", "Paquete", "Contratadas", "Usadas", "Disponibles", "Estado"]) expect(out).toContain(`>${h}</th>`);
    expect(t).toContain("Parque Sur");
    expect(t).toContain("sin licencia");
    expect(t).toContain("terminada");
    expect(t).toContain("B · Integral");
    expect(out).toContain('aria-current="page"');
    expect(out).toMatch(/<a aria-current="page"[^>]*href="\/portal\/creditos"/);
  });

  it("Créditos «solo apps»: el menú no ofrece Mis proyectos", async () => {
    asManager("app_only");
    getPortalCredits.mockResolvedValue({ status: "ok", data: { projects: [], available_active: 0 } });
    const out = await html(CreditsPage);
    expect(out).not.toContain("Mis proyectos");
    expect(text(out)).toContain("Aún no hay");
  });

  it("Créditos: error de carga → aviso", async () => {
    asManager();
    getPortalCredits.mockResolvedValue({ status: "error" });
    expect(text(await html(CreditsPage))).toContain("No fue posible cargar los créditos.");
  });

  it("Personal: horas por piloto y sin fila de total", async () => {
    asManager();
    getPortalPilots.mockResolvedValue({
      status: "ok",
      data: [
        { user_id: "u1", full_name: "Ana Piloto", email: "ana@c.test", is_active: true, is_manager: false, license_number: "LIC-1", flight_seconds: 51600, projects: [{ id: "p1", name: "Parque Norte" }], app_last_seen_at: null, app_version: null, app_device: null },
        { user_id: "u2", full_name: null, email: "beto@c.test", is_active: false, is_manager: false, license_number: null, flight_seconds: 2700, projects: [], app_last_seen_at: null, app_version: null, app_device: null },
      ],
    });
    const out = await html(PilotsPage);
    const t = text(out);
    for (const h of ["Nombre", "Correo", "No. de licencia", "Horas de vuelo", "Proyectos", "App", "Estado"]) expect(out).toContain(`>${h}</th>`);
    expect(t).toContain("14 h 20 min");
    expect(t).toContain("45 min");
    expect(t).toContain("LIC-1");
    expect(t).toContain("Parque Norte");
    expect(t).toMatch(/\bactivo\b/);
    expect(t).toContain("inactivo");
    expect(t).not.toMatch(/total/i);
    expect(t).not.toContain("15 h 5 min");
    expect(out.match(/<tr/g)?.length).toBe(3); // cabecera + 2 pilotos
  });

  it("Personal: columna «App» con el último uso, «Sin uso» y la etiqueta «Gerente»", async () => {
    asManager();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T12:00:00Z"));
    try {
      getPortalPilots.mockResolvedValue({
        status: "ok",
        data: [
          { user_id: "u1", full_name: "Ana Piloto", email: "ana@c.test", is_active: true, is_manager: false, license_number: null, flight_seconds: 0, projects: [], app_last_seen_at: "2026-12-12T10:00:00Z", app_version: "4.1", app_device: "Pixel 7" },
          { user_id: "u2", full_name: "Gema Gerente", email: "gema@c.test", is_active: true, is_manager: true, license_number: null, flight_seconds: 0, projects: [], app_last_seen_at: null, app_version: null, app_device: null },
        ],
      });
      const t = text(await html(PilotsPage));
      expect(t).toContain("Hace 2 h · v4.1 · Pixel 7");
      expect(t).toContain("Sin uso");
      expect(t).toMatch(/Gema Gerente Gerente/);
      expect(t).not.toMatch(/Ana Piloto Gerente/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Personal: sin pilotos → «Aún no hay …»; error → aviso", async () => {
    asManager();
    getPortalPilots.mockResolvedValue({ status: "ok", data: [] });
    expect(text(await html(PilotsPage))).toContain("Aún no hay pilotos");
    getPortalPilots.mockResolvedValue({ status: "error" });
    expect(text(await html(PilotsPage))).toContain("No fue posible cargar el personal.");
  });

  it("Equipos: controles con Activo/Quitado y permisos en mano; drones con último uso", async () => {
    asManager();
    getPortalEquipment.mockResolvedValue({
      status: "ok",
      data: {
        controllers: [
          { rc_serial: "RC-AAA", label: "Cuadrilla 1", project_name: "Parque Norte", status: "active", activated_at: "2026-11-01T10:00:00Z", last_seen_at: "2026-12-01T10:00:00Z", open_permits: 7 },
          { rc_serial: "RC-BBB", label: null, project_name: "Parque Norte", status: "revoked", activated_at: "2026-11-02T10:00:00Z", last_seen_at: null, open_permits: 0 },
        ],
        drones: [{ aircraft_serial: "DRN123", last_seen_at: "2026-12-02T10:00:00Z" }],
      },
    });
    const out = await html(EquipmentPage);
    const t = text(out);
    for (const h of ["Serie", "Etiqueta", "Proyecto", "Estado", "Permisos en mano", "Último uso"]) expect(out).toContain(`>${h}</th>`);
    expect(t).toContain("RC-AAA");
    expect(t).toContain("Activo");
    expect(t).toContain("Quitado");
    expect(out).toMatch(/>7</);
    expect(t).toContain("DRN123");
  });

  it("Equipos: listas vacías → «Aún no hay …»; error → aviso", async () => {
    asManager();
    getPortalEquipment.mockResolvedValue({ status: "ok", data: { controllers: [], drones: [] } });
    const t = text(await html(EquipmentPage));
    expect(t).toContain("Aún no hay controles");
    expect(t).toContain("Aún no hay drones");
    getPortalEquipment.mockResolvedValue({ status: "error" });
    expect(text(await html(EquipmentPage))).toContain("No fue posible cargar los equipos.");
  });
});
