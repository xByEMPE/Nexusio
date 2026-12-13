import { beforeEach, describe, expect, it, vi } from "vitest";
import { LicenseInputSchema } from "@/contracts/inspections-admin";

type Res = { data?: unknown; error: { code?: string; message?: string; details?: string } | null };

const m = vi.hoisted(() => ({
  requireAdminAction: vi.fn(),
  createSessionClient: vi.fn(),
  revalidatePath: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: m.revalidatePath }));
vi.mock("@/lib/inspections/admin-action", () => ({
  requireAdminAction: m.requireAdminAction,
  dbErrorMessage: (_e: unknown, fb: string) => fb,
  fail: (message: string) => ({ ok: false, message }),
}));
vi.mock("@/services/supabase/server", () => ({ createSessionClient: m.createSessionClient }));

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const LICENSE = "33333333-3333-4333-8333-333333333333";
const CTRL = "44444444-4444-4444-8444-444444444444";
const LEASE = "55555555-5555-4555-8555-555555555555";

/** Consulta encadenable: cada método devuelve la misma consulta; `await` da `result`, `maybeSingle` da `single`. */
function query(result: Res, single: Res = result) {
  const q: Record<string, unknown> = {};
  for (const k of ["select", "eq", "neq", "insert", "update"]) q[k] = vi.fn(() => q);
  q.maybeSingle = vi.fn(async () => single);
  q.then = (ok: (v: Res) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(result).then(ok, ko);
  return q as Record<"select" | "eq" | "neq" | "insert" | "update" | "maybeSingle", ReturnType<typeof vi.fn>>;
}

let tables: Record<string, ReturnType<typeof query>[]>;
const useTable = (name: string, ...qs: ReturnType<typeof query>[]) => (tables[name] = qs);

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

async function load() {
  vi.resetModules();
  return await import("./licenses");
}

const scope = { data: { licenses: { project_id: PROJECT, projects: { organization_id: ORG } } }, error: null };

beforeEach(() => {
  vi.clearAllMocks();
  tables = {};
  m.requireAdminAction.mockResolvedValue({ viewer: { user: { id: "admin" } } });
  m.from.mockImplementation((t: string) => {
    const q = tables[t]?.shift();
    if (!q) throw new Error(`tabla sin preparar: ${t}`);
    return q;
  });
  m.rpc.mockResolvedValue({ data: null, error: null });
  m.createSessionClient.mockResolvedValue({ from: m.from, rpc: m.rpc });
});

const base = { project_id: PROJECT, package: "a_one_stop", machines_total: "8", max_controllers: "2" };

describe("saveLicense", () => {
  it("proyecto sin licencia: inserta con lote de 10 cuando el campo viene vacío", async () => {
    useTable("projects", query({ data: { organization_id: ORG, licenses: null }, error: null }));
    const ins = query({ error: null });
    useTable("licenses", ins);
    const { saveLicense } = await load();
    expect(await saveLicense(form({ ...base, lease_size: "" }))).toEqual({ ok: true });
    expect(ins.insert).toHaveBeenCalledWith({
      project_id: PROJECT,
      package: "a_one_stop",
      machines_total: 8,
      max_controllers: 2,
      lease_size: 10,
    });
    expect(m.revalidatePath).toHaveBeenCalledWith(`/admin/proyectos/${PROJECT}/licencia`);
    expect(m.revalidatePath).toHaveBeenCalledWith(`/admin/clientes/${ORG}`);
    expect(m.revalidatePath).toHaveBeenCalledWith(`/admin/clientes/${ORG}/licencias`);
  });

  it("licencia terminada y máquinas de 5 a 8: actualiza y la reabre en la misma operación", async () => {
    useTable("projects", query({ data: { organization_id: ORG, licenses: { id: LICENSE, status: "finished", machines_total: 5 } }, error: null }));
    const upd = query({ data: [{ id: LICENSE }], error: null });
    useTable("licenses", upd);
    const { saveLicense } = await load();
    expect(await saveLicense(form({ ...base, lease_size: "10" }))).toEqual({ ok: true });
    expect(upd.update).toHaveBeenCalledWith(expect.objectContaining({ machines_total: 8, status: "active" }));
    expect(upd.eq).toHaveBeenCalledWith("id", LICENSE);
  });

  it("licencia activa: actualiza sin tocar el estado", async () => {
    useTable("projects", query({ data: { organization_id: ORG, licenses: { id: LICENSE, status: "active", machines_total: 5 } }, error: null }));
    const upd = query({ data: [{ id: LICENSE }], error: null });
    useTable("licenses", upd);
    const { saveLicense } = await load();
    expect(await saveLicense(form({ ...base, lease_size: "10" }))).toEqual({ ok: true });
    expect(upd.update).toHaveBeenCalledWith({ package: "a_one_stop", machines_total: 8, max_controllers: 2, lease_size: 10 });
  });

  it("licencia existente y lote vacío: conserva el lote actual (no lo manda en la actualización)", async () => {
    useTable("projects", query({ data: { organization_id: ORG, licenses: { id: LICENSE, status: "active", machines_total: 5 } }, error: null }));
    const upd = query({ data: [{ id: LICENSE }], error: null });
    useTable("licenses", upd);
    const { saveLicense } = await load();
    expect(await saveLicense(form({ ...base, lease_size: "" }))).toEqual({ ok: true });
    expect(upd.update).toHaveBeenCalledWith({ package: "a_one_stop", machines_total: 8, max_controllers: 2 });
  });

  it("no-admin: rechazado antes de tocar la base", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "No tienes permiso para esta acción." } });
    const { saveLicense } = await load();
    expect(await saveLicense(form({ ...base, lease_size: "10" }))).toEqual({ ok: false, message: "No tienes permiso para esta acción." });
    expect(m.createSessionClient).not.toHaveBeenCalled();
    expect(m.from).not.toHaveBeenCalled();
  });

  it.each(["0", "101"])("lote %s: rechazado sin tocar la base", async (lease) => {
    const { saveLicense } = await load();
    expect((await saveLicense(form({ ...base, lease_size: lease }))).ok).toBe(false);
    expect(m.from).not.toHaveBeenCalled();
  });
});

describe("LicenseInputSchema", () => {
  const ok = { project_id: PROJECT, package: "a_one_stop", machines_total: 8, max_controllers: 2 };
  it("lote de 0 y de 101: rechazados", () => {
    expect(LicenseInputSchema.safeParse({ ...ok, lease_size: 0 }).success).toBe(false);
    expect(LicenseInputSchema.safeParse({ ...ok, lease_size: 101 }).success).toBe(false);
  });
  it("sin lote: 10 por defecto", () => {
    expect(LicenseInputSchema.parse(ok).lease_size).toBe(10);
  });
  it("máquinas o controles en 0: rechazados", () => {
    expect(LicenseInputSchema.safeParse({ ...ok, machines_total: 0 }).success).toBe(false);
    expect(LicenseInputSchema.safeParse({ ...ok, max_controllers: 0 }).success).toBe(false);
  });
});

describe("setLicenseStatus", () => {
  it("suspende la licencia", async () => {
    const look = query({ data: { project_id: PROJECT, projects: { organization_id: ORG } }, error: null });
    const upd = query({ data: [{ id: LICENSE, status: "suspended" }], error: null });
    useTable("licenses", look, upd);
    const { setLicenseStatus } = await load();
    expect(await setLicenseStatus(form({ license_id: LICENSE, status: "suspended" }))).toEqual({ ok: true, message: "Licencia suspendida." });
    expect(upd.update).toHaveBeenCalledWith({ status: "suspended" });
  });
  it("reactivar: si el trigger la deja terminada, el aviso dice el estado real", async () => {
    const look = query({ data: { project_id: PROJECT, projects: { organization_id: ORG } }, error: null });
    const upd = query({ data: [{ id: LICENSE, status: "finished" }], error: null });
    useTable("licenses", look, upd);
    const { setLicenseStatus } = await load();
    expect(await setLicenseStatus(form({ license_id: LICENSE, status: "active" }))).toEqual({
      ok: true,
      message: "La licencia quedó terminada: ya tiene todas sus máquinas confirmadas.",
    });
    expect(upd.update).toHaveBeenCalledWith({ status: "active" });
  });
  it("finished no se acepta como estado", async () => {
    const { setLicenseStatus } = await load();
    expect((await setLicenseStatus(form({ license_id: LICENSE, status: "finished" }))).ok).toBe(false);
    expect(m.from).not.toHaveBeenCalled();
  });
});

describe("controles", () => {
  it("restoreController con controller_limit: mensaje en español", async () => {
    useTable("license_controllers", query(scope));
    m.rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "controller_limit" } });
    const { restoreController } = await load();
    expect(await restoreController(form({ controller_id: CTRL }))).toEqual({
      ok: false,
      message: "Sube el número de controles o quita otro primero",
    });
    expect(m.rpc).toHaveBeenCalledWith("admin_restore_controller", { p_controller: CTRL });
  });
  it("revokeController: llama la RPC y revalida", async () => {
    useTable("license_controllers", query(scope));
    const { revokeController } = await load();
    expect(await revokeController(form({ controller_id: CTRL }))).toEqual({ ok: true });
    expect(m.rpc).toHaveBeenCalledWith("admin_revoke_controller", { p_controller: CTRL });
    expect(m.revalidatePath).toHaveBeenCalledWith(`/admin/proyectos/${PROJECT}/licencia`);
  });
  it("setControllerLabel vacío: guarda null", async () => {
    const upd = query({ data: [{ id: CTRL }], error: null });
    useTable("license_controllers", query(scope), upd);
    const { setControllerLabel } = await load();
    expect(await setControllerLabel(form({ controller_id: CTRL, label: "   " }))).toEqual({ ok: true });
    expect(upd.update).toHaveBeenCalledWith({ label: null });
  });
  it("setControllerLabel de más de 60: rechazado", async () => {
    const { setControllerLabel } = await load();
    expect((await setControllerLabel(form({ controller_id: CTRL, label: "x".repeat(61) }))).ok).toBe(false);
    expect(m.from).not.toHaveBeenCalled();
  });
  it("no-admin: rechazado antes de cualquier llamada", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "No tienes permiso para esta acción." } });
    const { revokeController } = await load();
    expect((await revokeController(form({ controller_id: CTRL }))).ok).toBe(false);
    expect(m.from).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe("saldo", () => {
  it("releaseForfeited con lease_not_forfeited: «ya se devolvió»", async () => {
    useTable("license_leases", query(scope));
    m.rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "lease_not_forfeited" } });
    const { releaseForfeited } = await load();
    expect(await releaseForfeited(form({ lease_id: LEASE }))).toEqual({
      ok: false,
      message: "Este lote ya se devolvió o ya no está perdido.",
    });
    expect(m.rpc).toHaveBeenCalledWith("license_release_forfeited", { p_lease: LEASE });
  });
  it("releaseForfeited con la RPC devolviendo 0: «ya se devolvió»", async () => {
    useTable("license_leases", query(scope));
    m.rpc.mockResolvedValue({ data: 0, error: null });
    const { releaseForfeited } = await load();
    expect(await releaseForfeited(form({ lease_id: LEASE }))).toEqual({
      ok: false,
      message: "Este lote ya se devolvió o ya no está perdido.",
    });
    expect(m.revalidatePath).not.toHaveBeenCalled();
  });
  it("releaseForfeited con la RPC devolviendo 3: ok", async () => {
    useTable("license_leases", query(scope));
    m.rpc.mockResolvedValue({ data: 3, error: null });
    const { releaseForfeited } = await load();
    expect(await releaseForfeited(form({ lease_id: LEASE }))).toEqual({ ok: true });
  });
  it("releaseReservation: llama la RPC con el uso", async () => {
    useTable("license_usages", query({ data: { project_id: PROJECT, projects: { organization_id: ORG } }, error: null }));
    const { releaseReservation } = await load();
    expect(await releaseReservation(form({ usage_id: LEASE }))).toEqual({ ok: true });
    expect(m.rpc).toHaveBeenCalledWith("license_release_reservation", { p_usage: LEASE });
  });
});

describe("tope de máquinas", () => {
  const overCap = (details?: string) => ({ code: "P0001", message: "machines_over_project", ...(details !== undefined ? { details } : {}) });

  it("subir las máquinas por encima del tope de 60: mensaje con el tope", async () => {
    useTable("projects", query({ data: { organization_id: ORG, licenses: { id: LICENSE, status: "active", machines_total: 5 } }, error: null }));
    useTable("licenses", query({ data: null, error: overCap("60") }));
    const { saveLicense } = await load();
    expect(await saveLicense(form({ ...base, machines_total: "61", lease_size: "10" }))).toEqual({
      ok: false,
      message: "El proyecto tiene 60 máquinas en sus parques; no se pueden contratar más.",
    });
    expect(m.revalidatePath).not.toHaveBeenCalled();
  });

  it("crear la licencia con tope 0: pide ligar un parque", async () => {
    useTable("projects", query({ data: { organization_id: ORG, licenses: null }, error: null }));
    useTable("licenses", query({ error: overCap("0") }));
    const { saveLicense } = await load();
    expect(await saveLicense(form({ ...base, lease_size: "10" }))).toEqual({ ok: false, message: "Liga primero un parque al proyecto." });
  });

  it("error sin detalle: el tope sale de project_machine_cap", async () => {
    useTable("projects", query({ data: { organization_id: ORG, licenses: null }, error: null }));
    useTable("licenses", query({ error: overCap() }));
    m.rpc.mockResolvedValue({ data: 60, error: null });
    const { saveLicense } = await load();
    expect(await saveLicense(form({ ...base, lease_size: "10" }))).toEqual({
      ok: false,
      message: "El proyecto tiene 60 máquinas en sus parques; no se pueden contratar más.",
    });
    expect(m.rpc).toHaveBeenCalledWith("project_machine_cap", { p: PROJECT });
  });

  it("error sin detalle y tope 1: pide el tope una sola vez y usa el singular", async () => {
    useTable("projects", query({ data: { organization_id: ORG, licenses: null }, error: null }));
    useTable("licenses", query({ error: overCap() }));
    m.rpc.mockResolvedValue({ data: 1, error: null });
    const { saveLicense } = await load();
    expect(await saveLicense(form({ ...base, lease_size: "10" }))).toEqual({
      ok: false,
      message: "El proyecto tiene 1 máquina en sus parques; no se pueden contratar más.",
    });
    expect(m.rpc.mock.calls.filter(([fn]) => fn === "project_machine_cap")).toHaveLength(1);
  });

  it("cambiar el estado: el error de tope no se traduce como tope ni pide el tope", async () => {
    const look = query({ data: { project_id: PROJECT, projects: { organization_id: ORG } }, error: null });
    useTable("licenses", look, query({ data: null, error: overCap("60") }));
    const { setLicenseStatus } = await load();
    const res = await setLicenseStatus(form({ license_id: LICENSE, status: "active" }));
    const { licenseErrorMessage } = await import("@/lib/admin/license-messages");
    expect(res).toEqual({ ok: false, message: licenseErrorMessage(overCap("60"), "No se pudo cambiar el estado de la licencia.") });
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
