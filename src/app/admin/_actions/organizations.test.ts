import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireAdminAction: vi.fn(),
  createSessionClient: vi.fn(),
  from: vi.fn(),
  update: vi.fn(),
  insert: vi.fn(),
  eq: vi.fn(),
  select: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/inspections/admin-action", () => ({
  requireAdminAction: m.requireAdminAction,
  dbErrorMessage: (_e: unknown, fb: string) => fb,
  fail: (message: string) => ({ ok: false, message }),
}));
vi.mock("@/services/supabase/server", () => ({ createSessionClient: m.createSessionClient }));

const ID = "11111111-1111-4111-8111-111111111111";
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

async function load() {
  vi.resetModules();
  return await import("./organizations");
}

beforeEach(() => {
  vi.clearAllMocks();
  m.requireAdminAction.mockResolvedValue({ viewer: { user: { id: "admin" } } });
  m.select.mockResolvedValue({ data: [{ id: ID }], error: null });
  m.eq.mockReturnValue({ select: m.select });
  m.update.mockReturnValue({ eq: m.eq });
  m.insert.mockResolvedValue({ error: null });
  m.from.mockReturnValue({ update: m.update, insert: m.insert });
  m.createSessionClient.mockResolvedValue({ from: m.from });
});

describe("setServiceMode", () => {
  it("app_only: actualiza el tipo de contrato del cliente", async () => {
    const { setServiceMode } = await load();
    expect(await setServiceMode(form({ id: ID, service_mode: "app_only" }))).toEqual({ ok: true });
    expect(m.from).toHaveBeenCalledWith("organizations");
    expect(m.update).toHaveBeenCalledWith({ service_mode: "app_only" });
    expect(m.eq).toHaveBeenCalledWith("id", ID);
  });
  it("valor no válido: falla sin tocar la base", async () => {
    const { setServiceMode } = await load();
    const r = await setServiceMode(form({ id: ID, service_mode: "premium" }));
    expect(r.ok).toBe(false);
    expect(m.createSessionClient).not.toHaveBeenCalled();
    expect(m.from).not.toHaveBeenCalled();
  });
  it("id no válido: falla sin tocar la base", async () => {
    const { setServiceMode } = await load();
    expect((await setServiceMode(form({ id: "x", service_mode: "app_only" }))).ok).toBe(false);
    expect(m.from).not.toHaveBeenCalled();
  });
  it("no-admin: sin permiso y sin tocar la base", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "No tienes permiso para esta acción." } });
    const { setServiceMode } = await load();
    expect(await setServiceMode(form({ id: ID, service_mode: "app_only" }))).toEqual({
      ok: false,
      message: "No tienes permiso para esta acción.",
    });
    expect(m.from).not.toHaveBeenCalled();
  });
  it("cliente inexistente: no se encontró", async () => {
    m.select.mockResolvedValue({ data: [], error: null });
    const { setServiceMode } = await load();
    expect(await setServiceMode(form({ id: ID, service_mode: "full_platform" }))).toEqual({
      ok: false,
      message: "No se encontró el cliente.",
    });
  });
});

describe("createOrganization", () => {
  it("sin tipo de contrato: usa full_platform", async () => {
    const { createOrganization } = await load();
    expect(await createOrganization(form({ name: "Cliente C", slug: "cliente-c" }))).toEqual({ ok: true });
    expect(m.insert).toHaveBeenCalledWith({ name: "Cliente C", slug: "cliente-c", service_mode: "full_platform" });
  });
  it("con app_only: lo guarda", async () => {
    const { createOrganization } = await load();
    expect(await createOrganization(form({ name: "Cliente C", slug: "cliente-c", service_mode: "app_only" }))).toEqual({ ok: true });
    expect(m.insert).toHaveBeenCalledWith({ name: "Cliente C", slug: "cliente-c", service_mode: "app_only" });
  });
  it("tipo de contrato no válido: falla sin tocar la base", async () => {
    const { createOrganization } = await load();
    expect((await createOrganization(form({ name: "Cliente C", slug: "cliente-c", service_mode: "x" }))).ok).toBe(false);
    expect(m.from).not.toHaveBeenCalled();
  });
});
