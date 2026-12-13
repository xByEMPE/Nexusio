import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireAdminAction: vi.fn(),
  createSessionClient: vi.fn(),
  from: vi.fn(),
  update: vi.fn(),
  insert: vi.fn(),
  eq: vi.fn(),
  select: vi.fn(),
  read: vi.fn(),
  current: vi.fn(),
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

/** Consulta encadenable que al esperarse da `result`. */
const chain = (result: unknown) => {
  const q: Record<string, unknown> = {};
  for (const k of ["select", "eq", "in"]) q[k] = vi.fn(() => q);
  q.then = (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(result).then(ok, ko);
  return q as Record<"select" | "eq" | "in", ReturnType<typeof vi.fn>>;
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
  m.current.mockResolvedValue({ data: { service_mode: "full_platform" }, error: null });
  m.from.mockImplementation((t: string) =>
    t === "organizations" ? { update: m.update, insert: m.insert, select: m.read } : chain({ data: [], error: null }),
  );
  m.read.mockReturnValue({ eq: vi.fn(() => ({ maybeSingle: m.current })) });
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
  describe("aviso de Lectores al pasar a «solo apps»", () => {
    const V1 = "33333333-3333-4333-8333-333333333333";
    const V2 = "44444444-4444-4444-8444-444444444444";
    let members: ReturnType<typeof chain>;
    let assignments: ReturnType<typeof chain>;
    const setup = (viewerIds: string[], rows: { user_id: string }[]) => {
      members = chain({ data: viewerIds.map((user_id) => ({ user_id })), error: null });
      assignments = chain({ data: rows, error: null });
      m.from.mockImplementation((t: string) =>
        t === "organizations" ? { update: m.update, select: m.read } : t === "organization_members" ? members : t === "project_assignments" ? assignments : null,
      );
    };

    it("2 Lectores registrados: avisa con (2)", async () => {
      setup([V1, V2], [{ user_id: V1 }, { user_id: V2 }]);
      const { setServiceMode } = await load();
      expect(await setServiceMode(form({ id: ID, service_mode: "app_only" }))).toEqual({
        ok: true,
        message: "Los Lectores de este cliente (2) dejan de ver sus proyectos hasta que vuelva a «App + plataforma».",
      });
      expect(members.eq).toHaveBeenCalledWith("organization_id", ID);
      expect(members.eq).toHaveBeenCalledWith("role", "client_viewer");
      expect(assignments.eq).toHaveBeenCalledWith("projects.organization_id", ID);
      expect(assignments.in).toHaveBeenCalledWith("user_id", [V1, V2]);
    });

    it("sin registros de Lectores: sin aviso", async () => {
      setup([V1], []);
      const { setServiceMode } = await load();
      expect(await setServiceMode(form({ id: ID, service_mode: "app_only" }))).toEqual({ ok: true });
    });

    it("sin Lectores: sin aviso y sin consultar asignaciones", async () => {
      setup([], []);
      const { setServiceMode } = await load();
      expect(await setServiceMode(form({ id: ID, service_mode: "app_only" }))).toEqual({ ok: true });
      expect(m.from).not.toHaveBeenCalledWith("project_assignments");
    });

    it("a «App + plataforma»: no cuenta Lectores", async () => {
      setup([V1], [{ user_id: V1 }]);
      const { setServiceMode } = await load();
      expect(await setServiceMode(form({ id: ID, service_mode: "full_platform" }))).toEqual({ ok: true });
      expect(m.from).not.toHaveBeenCalledWith("organization_members");
    });
  });

  it("mismo tipo que ya tiene: ok sin mensaje y sin actualizar", async () => {
    m.current.mockResolvedValue({ data: { service_mode: "app_only" }, error: null });
    const { setServiceMode } = await load();
    expect(await setServiceMode(form({ id: ID, service_mode: "app_only" }))).toEqual({ ok: true });
    expect(m.update).not.toHaveBeenCalled();
  });
  it("falla la lectura del tipo actual: error sin actualizar", async () => {
    m.current.mockResolvedValue({ data: null, error: { message: "x" } });
    const { setServiceMode } = await load();
    expect(await setServiceMode(form({ id: ID, service_mode: "app_only" }))).toEqual({
      ok: false,
      message: "No se pudo cambiar el tipo de contrato.",
    });
    expect(m.update).not.toHaveBeenCalled();
  });
  it("cliente inexistente al leer: no se encontró sin actualizar", async () => {
    m.current.mockResolvedValue({ data: null, error: null });
    const { setServiceMode } = await load();
    expect(await setServiceMode(form({ id: ID, service_mode: "app_only" }))).toEqual({ ok: false, message: "No se encontró el cliente." });
    expect(m.update).not.toHaveBeenCalled();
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
  it("cliente que desaparece entre la lectura y la actualización: no se encontró", async () => {
    m.select.mockResolvedValue({ data: [], error: null });
    const { setServiceMode } = await load();
    expect(await setServiceMode(form({ id: ID, service_mode: "app_only" }))).toEqual({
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
