import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { logError } = vi.hoisted(() => ({ logError: vi.fn() }));
vi.mock("@/lib/observability/logger", () => ({ createLogger: () => ({ error: logError }) }));

const { createSessionClient, rpc } = vi.hoisted(() => ({ createSessionClient: vi.fn(), rpc: vi.fn() }));
vi.mock("@/services/supabase/server", () => ({ createSessionClient }));

import { getPortalCredits, getPortalEquipment, getPortalPilots } from "./client-data";

const ORG = "11111111-1111-4111-8111-111111111111";

const LICENSED = { project_id: "p1", name: "Parque Norte", license: { package: "a_three_stop", status: "active" }, contracted: 30, confirmed: 12, available: 18 };
const CREDITS = {
  projects: [
    LICENSED,
    { project_id: "p2", name: "Parque Sur", license: null, contracted: 0, confirmed: 0, available: 0 },
  ],
  available_active: 18,
};

const PILOTS = [
  {
    user_id: "u1",
    full_name: "Ana Piloto",
    email: "ana@cliente.test",
    is_active: true,
    license_number: "AFAC-1",
    is_manager: false,
    flight_seconds: 7200,
    projects: [{ id: "p1", name: "Parque Norte" }],
    app_last_seen_at: "2026-12-12T10:00:00Z",
    app_version: "4.1",
    app_device: "Pixel 7",
  },
  {
    user_id: "u2",
    full_name: null,
    email: null,
    is_active: false,
    is_manager: true,
    license_number: null,
    flight_seconds: 0,
    projects: [],
    app_last_seen_at: null,
    app_version: null,
    app_device: null,
  },
];

const CONTROLLER = {
  rc_serial: "RC-1",
  label: null,
  project_name: "Parque Norte",
  status: "active",
  activated_at: "2026-12-01T10:00:00Z",
  last_seen_at: null,
  open_permits: 2,
};
const EQUIPMENT = {
  controllers: [CONTROLLER, { ...CONTROLLER, rc_serial: "RC-2", label: "Torre", status: "revoked", last_seen_at: "2026-12-02T10:00:00Z" }],
  drones: [{ aircraft_serial: "AC-1", last_seen_at: null }],
};

const ok = (data: unknown) => rpc.mockResolvedValue({ data, error: null });

describe("lectura del portal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createSessionClient.mockResolvedValue({ rpc });
  });

  it("créditos válidos → ok con la RPC del portal", async () => {
    ok(CREDITS);
    await expect(getPortalCredits(ORG)).resolves.toEqual({ status: "ok", data: CREDITS });
    expect(rpc).toHaveBeenCalledWith("portal_client_credits", { p_org: ORG });
  });

  it("pilotos válidos → ok con la RPC del portal", async () => {
    ok(PILOTS);
    await expect(getPortalPilots(ORG)).resolves.toEqual({ status: "ok", data: PILOTS });
    expect(rpc).toHaveBeenCalledWith("portal_client_pilots", { p_org: ORG });
  });

  it("equipos válidos → ok con la RPC del portal", async () => {
    ok(EQUIPMENT);
    await expect(getPortalEquipment(ORG)).resolves.toEqual({ status: "ok", data: EQUIPMENT });
    expect(rpc).toHaveBeenCalledWith("portal_client_equipment", { p_org: ORG });
  });

  it.each([
    ["créditos", getPortalCredits],
    ["pilotos", getPortalPilots],
    ["equipos", getPortalEquipment],
  ] as const)("%s: error de la RPC (p. ej. 42501) → error", async (_n, fn) => {
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "not_allowed" } });
    await expect(fn(ORG)).resolves.toEqual({ status: "error" });
  });

  it.each([
    ["créditos", getPortalCredits],
    ["pilotos", getPortalPilots],
    ["equipos", getPortalEquipment],
  ] as const)("%s: sin cliente de sesión → error", async (_n, fn) => {
    createSessionClient.mockResolvedValue(null);
    await expect(fn(ORG)).resolves.toEqual({ status: "error" });
  });

  it("error de la RPC: registra portal.rpc_failed con la función y el código", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "not_allowed" } });
    await expect(getPortalCredits(ORG)).resolves.toEqual({ status: "error" });
    expect(logError).toHaveBeenCalledWith("portal.rpc_failed", { fn: "portal_client_credits", code: "42501" });
  });

  it("sin cliente de sesión: registra portal.no_session_client", async () => {
    createSessionClient.mockResolvedValue(null);
    await expect(getPortalPilots(ORG)).resolves.toEqual({ status: "error" });
    expect(logError).toHaveBeenCalledWith("portal.no_session_client", { fn: "portal_client_pilots" });
  });

  it("forma inesperada: registra portal.rpc_shape", async () => {
    ok({ projects: "x" });
    await expect(getPortalCredits(ORG)).resolves.toEqual({ status: "error" });
    expect(logError).toHaveBeenCalledWith("portal.rpc_shape", { fn: "portal_client_credits" });
  });

  it.each([-1, 1.5])("conteo de créditos %s → error", async (n) => {
    ok({ ...CREDITS, projects: [{ ...LICENSED, confirmed: n }] });
    await expect(getPortalCredits(ORG)).resolves.toEqual({ status: "error" });
  });

  it("saldo disponible negativo (excedentes) es válido", async () => {
    ok({ ...CREDITS, projects: [{ ...LICENSED, available: -2 }], available_active: -2 });
    const r = await getPortalCredits(ORG);
    expect(r.status).toBe("ok");
  });

  it("saldo disponible no entero → error", async () => {
    ok({ ...CREDITS, projects: [{ ...LICENSED, available: 1.5 }] });
    await expect(getPortalCredits(ORG)).resolves.toEqual({ status: "error" });
    ok({ ...CREDITS, available_active: 1.5 });
    await expect(getPortalCredits(ORG)).resolves.toEqual({ status: "error" });
  });

  it("conteo de permisos abiertos negativo → error", async () => {
    ok({ ...EQUIPMENT, controllers: [{ ...CONTROLLER, open_permits: -1 }] });
    await expect(getPortalEquipment(ORG)).resolves.toEqual({ status: "error" });
  });

  it("control con una clave de más → error", async () => {
    ok({ ...EQUIPMENT, controllers: [{ ...CONTROLLER, license_id: "l1" }] });
    await expect(getPortalEquipment(ORG)).resolves.toEqual({ status: "error" });
  });

  it("control sin una clave → error", async () => {
    const { open_permits: _omit, ...missing } = CONTROLLER;
    ok({ ...EQUIPMENT, controllers: [missing] });
    await expect(getPortalEquipment(ORG)).resolves.toEqual({ status: "error" });
  });

  it("estado de control desconocido → error", async () => {
    ok({ ...EQUIPMENT, controllers: [{ ...CONTROLLER, status: "lost" }] });
    await expect(getPortalEquipment(ORG)).resolves.toEqual({ status: "error" });
  });

  it("piloto con una clave de más (p. ej. rol) → error", async () => {
    ok([{ ...PILOTS[0], role: "client_pilot" }]);
    await expect(getPortalPilots(ORG)).resolves.toEqual({ status: "error" });
  });

  it.each(["is_manager", "app_last_seen_at", "app_version", "app_device"] as const)("piloto sin `%s` → error", async (key) => {
    const { [key]: _omit, ...missing } = PILOTS[0]!;
    ok([missing]);
    await expect(getPortalPilots(ORG)).resolves.toEqual({ status: "error" });
  });

  it("proyecto de créditos sin `available` o con paquete desconocido → error", async () => {
    const { available: _omit, ...missing } = LICENSED;
    ok({ ...CREDITS, projects: [missing] });
    await expect(getPortalCredits(ORG)).resolves.toEqual({ status: "error" });
    ok({ ...CREDITS, projects: [{ ...LICENSED, license: { package: "z", status: "active" } }] });
    await expect(getPortalCredits(ORG)).resolves.toEqual({ status: "error" });
  });
});
