import { beforeEach, describe, expect, it, vi } from "vitest";

type Res = { data?: unknown; error: { code?: string; message?: string } | null };

const m = vi.hoisted(() => ({
  requireAdminAction: vi.fn(),
  createSessionClient: vi.fn(),
  revalidatePath: vi.fn(),
  from: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: m.revalidatePath }));
vi.mock("@/lib/inspections/admin-action", () => ({
  requireAdminAction: m.requireAdminAction,
  dbErrorMessage: (_e: unknown, fb: string) => fb,
  fail: (message: string) => ({ ok: false, message }),
}));
vi.mock("@/services/supabase/server", () => ({ createSessionClient: m.createSessionClient }));

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "66666666-6666-4666-8666-666666666666";
const ADMIN = "77777777-7777-4777-8777-777777777777";
const NOT_PILOT = "Esa persona no es piloto de este cliente.";

/** Consulta encadenable: cada método devuelve la misma consulta; `await` da `result`, `maybeSingle` da `single`. */
function query(result: Res, single: Res = result) {
  const q: Record<string, unknown> = {};
  for (const k of ["select", "eq", "upsert"]) q[k] = vi.fn(() => q);
  q.maybeSingle = vi.fn(async () => single);
  q.then = (ok: (v: Res) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(result).then(ok, ko);
  return q as Record<"select" | "eq" | "upsert" | "maybeSingle", ReturnType<typeof vi.fn>>;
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
  return await import("./pilots");
}

const member = (role = "client_pilot", flies = false) => query({ data: { role, flies }, error: null });

beforeEach(() => {
  vi.clearAllMocks();
  tables = {};
  m.requireAdminAction.mockResolvedValue({ viewer: { user: { id: ADMIN } } });
  m.from.mockImplementation((t: string) => {
    const q = tables[t]?.shift();
    if (!q) throw new Error(`tabla sin preparar: ${t}`);
    return q;
  });
  m.createSessionClient.mockResolvedValue({ from: m.from });
});

describe("setPilotLicenseNumber", () => {
  it("guarda el número recortado con upsert sobre user_id y revalida Personal", async () => {
    const look = member();
    useTable("organization_members", look);
    const up = query({ error: null });
    useTable("pilot_profiles", up);
    const { setPilotLicenseNumber } = await load();
    expect(await setPilotLicenseNumber(form({ organization_id: ORG, user_id: USER, license_number: "  AFAC 12345  " }))).toEqual({ ok: true });
    expect(look.eq).toHaveBeenCalledWith("organization_id", ORG);
    expect(look.eq).toHaveBeenCalledWith("user_id", USER);
    expect(look.select).toHaveBeenCalledWith("role, flies");
    expect(up.upsert).toHaveBeenCalledWith({ user_id: USER, license_number: "AFAC 12345", updated_by: ADMIN }, { onConflict: "user_id" });
    expect(m.revalidatePath).toHaveBeenCalledWith(`/admin/clientes/${ORG}/personal`);
  });

  it("vacío: guarda null", async () => {
    useTable("organization_members", member());
    const up = query({ error: null });
    useTable("pilot_profiles", up);
    const { setPilotLicenseNumber } = await load();
    expect(await setPilotLicenseNumber(form({ organization_id: ORG, user_id: USER, license_number: "   " }))).toEqual({ ok: true });
    expect(up.upsert).toHaveBeenCalledWith({ user_id: USER, license_number: null, updated_by: ADMIN }, { onConflict: "user_id" });
  });

  it("65 caracteres: rechazado sin tocar la base", async () => {
    const { setPilotLicenseNumber } = await load();
    const r = await setPilotLicenseNumber(form({ organization_id: ORG, user_id: USER, license_number: "x".repeat(65) }));
    expect(r.ok).toBe(false);
    expect(m.from).not.toHaveBeenCalled();
  });

  it("64 caracteres: aceptado", async () => {
    useTable("organization_members", member());
    const up = query({ error: null });
    useTable("pilot_profiles", up);
    const { setPilotLicenseNumber } = await load();
    expect(await setPilotLicenseNumber(form({ organization_id: ORG, user_id: USER, license_number: "x".repeat(64) }))).toEqual({ ok: true });
  });

  it("no es piloto de este cliente: mensaje fijo y no escribe", async () => {
    useTable("organization_members", query({ data: null, error: null }));
    const { setPilotLicenseNumber } = await load();
    expect(await setPilotLicenseNumber(form({ organization_id: ORG, user_id: USER, license_number: "AFAC 1" }))).toEqual({
      ok: false,
      message: NOT_PILOT,
    });
    expect(m.from).not.toHaveBeenCalledWith("pilot_profiles");
    expect(m.revalidatePath).not.toHaveBeenCalled();
  });

  it("Gerente que vuela: también guarda su número de licencia", async () => {
    useTable("organization_members", member("client_manager", true));
    const up = query({ error: null });
    useTable("pilot_profiles", up);
    const { setPilotLicenseNumber } = await load();
    expect(await setPilotLicenseNumber(form({ organization_id: ORG, user_id: USER, license_number: "AFAC 9" }))).toEqual({ ok: true });
    expect(up.upsert).toHaveBeenCalledWith({ user_id: USER, license_number: "AFAC 9", updated_by: ADMIN }, { onConflict: "user_id" });
  });

  it.each([
    ["Gerente que no vuela", "client_manager", false],
    ["Lector", "client_viewer", false],
  ] as const)("%s: no es piloto y no escribe", async (_n, role, flies) => {
    useTable("organization_members", member(role, flies));
    const { setPilotLicenseNumber } = await load();
    expect(await setPilotLicenseNumber(form({ organization_id: ORG, user_id: USER, license_number: "AFAC 1" }))).toEqual({
      ok: false,
      message: NOT_PILOT,
    });
    expect(m.from).not.toHaveBeenCalledWith("pilot_profiles");
  });

  it("error al buscar la membresía: devuelve mensaje y no escribe", async () => {
    useTable("organization_members", query({ data: null, error: { code: "42501" } }));
    const { setPilotLicenseNumber } = await load();
    expect(await setPilotLicenseNumber(form({ organization_id: ORG, user_id: USER, license_number: "AFAC 1" }))).toEqual({
      ok: false,
      message: "No se pudo guardar el número de licencia.",
    });
    expect(m.from).not.toHaveBeenCalledWith("pilot_profiles");
    expect(m.revalidatePath).not.toHaveBeenCalled();
  });

  it("ids no válidos: mensaje fijo sin tocar la base", async () => {
    const { setPilotLicenseNumber } = await load();
    expect(await setPilotLicenseNumber(form({ organization_id: "x", user_id: USER, license_number: "A" }))).toEqual({ ok: false, message: NOT_PILOT });
    expect(m.from).not.toHaveBeenCalled();
  });

  it("no-admin: rechazado antes de tocar la base", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "No tienes permiso para esta acción." } });
    const { setPilotLicenseNumber } = await load();
    expect(await setPilotLicenseNumber(form({ organization_id: ORG, user_id: USER, license_number: "AFAC 1" }))).toEqual({
      ok: false,
      message: "No tienes permiso para esta acción.",
    });
    expect(m.createSessionClient).not.toHaveBeenCalled();
    expect(m.from).not.toHaveBeenCalled();
  });

  it("error al guardar: devuelve mensaje", async () => {
    useTable("organization_members", member());
    useTable("pilot_profiles", query({ error: { code: "42501" } }));
    const { setPilotLicenseNumber } = await load();
    const r = await setPilotLicenseNumber(form({ organization_id: ORG, user_id: USER, license_number: "A" }));
    expect(r).toEqual({ ok: false, message: "No se pudo guardar el número de licencia." });
    expect(m.revalidatePath).not.toHaveBeenCalled();
  });
});
