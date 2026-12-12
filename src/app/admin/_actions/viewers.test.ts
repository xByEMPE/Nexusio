import { beforeEach, describe, expect, it, vi } from "vitest";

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

type Res = { data?: unknown; error: { code?: string; message?: string } | null };

/** Consulta encadenable: cada método devuelve la misma consulta; `await` da `result`, `maybeSingle` da `single`. */
function query(result: Res, single: Res = result) {
  const q: Record<string, unknown> = {};
  for (const k of ["select", "eq", "in", "insert", "delete"]) q[k] = vi.fn(() => q);
  q.maybeSingle = vi.fn(async () => single);
  q.then = (ok: (v: Res) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(result).then(ok, ko);
  return q as Record<"select" | "eq" | "in" | "insert" | "delete" | "maybeSingle", ReturnType<typeof vi.fn>>;
}

const PROJECT = "33333333-3333-4333-8333-333333333333";
const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const ok = { project_id: PROJECT, user_id: USER };

let queue: { table: string; q: ReturnType<typeof query> }[];
const project = () => query({ error: null }, { data: { organization_id: ORG }, error: null });
const member = (role: string | null) => query({ error: null }, { data: role ? { role } : null, error: null });
const viewerChecks = () => [
  { table: "projects", q: project() },
  { table: "organization_members", q: member("client_viewer") },
];

async function load() {
  vi.resetModules();
  return await import("./viewers");
}

beforeEach(() => {
  vi.clearAllMocks();
  queue = [];
  m.requireAdminAction.mockResolvedValue({ viewer: { user: { id: "admin" } } });
  m.from.mockImplementation((t: string) => {
    const next = queue.shift();
    if (!next) throw new Error(`consulta sin preparar: ${t}`);
    if (next.table !== t) throw new Error(`tabla inesperada: ${t} (se esperaba ${next.table})`);
    return next.q;
  });
  m.createSessionClient.mockResolvedValue({ from: m.from });
});

describe("addViewerProject", () => {
  it("no-admin: rechaza sin abrir la sesión", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "No tienes permiso para esta acción." } });
    const { addViewerProject } = await load();
    expect(await addViewerProject(form(ok))).toEqual({ ok: false, message: "No tienes permiso para esta acción." });
    expect(m.createSessionClient).not.toHaveBeenCalled();
  });

  it("uuid inválido: solicitud no válida sin tocar la base", async () => {
    const { addViewerProject } = await load();
    expect(await addViewerProject(form({ project_id: "x", user_id: USER }))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(await addViewerProject(form({ project_id: PROJECT }))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(m.from).not.toHaveBeenCalled();
  });

  it("registra al Lector y revalida el cliente y el proyecto", async () => {
    const ins = query({ error: null });
    const p = project();
    const mem = member("client_viewer");
    queue.push({ table: "projects", q: p }, { table: "organization_members", q: mem }, { table: "project_assignments", q: ins });
    const { addViewerProject } = await load();
    expect(await addViewerProject(form(ok))).toEqual({ ok: true });
    expect(p.eq).toHaveBeenCalledWith("id", PROJECT);
    expect(mem.eq).toHaveBeenCalledWith("organization_id", ORG);
    expect(mem.eq).toHaveBeenCalledWith("user_id", USER);
    expect(ins.insert).toHaveBeenCalledWith({ project_id: PROJECT, user_id: USER });
    expect(m.revalidatePath).toHaveBeenCalledWith("/admin/clientes", "layout");
    expect(m.revalidatePath).toHaveBeenCalledWith(`/admin/proyectos/${PROJECT}`);
  });

  it.each([
    [{ code: "23505", message: "duplicate key" }, "Ese Lector ya ve este proyecto."],
    [{ code: "P0001", message: "el cliente es solo apps: no admite lectores" }, "Este cliente es «Solo apps»: no admite Lectores."],
    [
      { code: "P0001", message: "solo se asigna personal técnico o de servicio, o un piloto o lector del cliente del proyecto" },
      "Solo se registra un Lector de este cliente.",
    ],
  ])("error %j → mensaje", async (error, message) => {
    queue.push(...viewerChecks(), { table: "project_assignments", q: query({ error }) });
    const { addViewerProject } = await load();
    expect(await addViewerProject(form(ok))).toEqual({ ok: false, message });
    expect(m.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([["client_pilot"], ["client_manager"], [null]])("membresía %j: solicitud no válida y no inserta", async (role) => {
    queue.push({ table: "projects", q: project() }, { table: "organization_members", q: member(role) });
    const { addViewerProject } = await load();
    expect(await addViewerProject(form(ok))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(m.from).toHaveBeenCalledTimes(2);
    expect(m.revalidatePath).not.toHaveBeenCalled();
  });

  it("proyecto inexistente: solicitud no válida y no inserta", async () => {
    queue.push({ table: "projects", q: query({ error: null }, { data: null, error: null }) });
    const { addViewerProject } = await load();
    expect(await addViewerProject(form(ok))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(m.from).toHaveBeenCalledTimes(1);
  });
});

describe("removeViewerProject", () => {

  it("no-admin: rechaza sin abrir la sesión", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "No tienes permiso para esta acción." } });
    const { removeViewerProject } = await load();
    expect(await removeViewerProject(form(ok))).toEqual({ ok: false, message: "No tienes permiso para esta acción." });
    expect(m.createSessionClient).not.toHaveBeenCalled();
  });

  it("uuid inválido: solicitud no válida sin tocar la base", async () => {
    const { removeViewerProject } = await load();
    expect(await removeViewerProject(form({ project_id: PROJECT, user_id: "x" }))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(m.from).not.toHaveBeenCalled();
  });

  it("Lector del cliente del proyecto: borra el registro y revalida", async () => {
    const p = project();
    const mem = member("client_viewer");
    const del = query({ data: [{ user_id: USER }], error: null });
    queue.push({ table: "projects", q: p }, { table: "organization_members", q: mem }, { table: "project_assignments", q: del });
    const { removeViewerProject } = await load();
    expect(await removeViewerProject(form(ok))).toEqual({ ok: true });
    expect(p.eq).toHaveBeenCalledWith("id", PROJECT);
    expect(mem.eq).toHaveBeenCalledWith("organization_id", ORG);
    expect(mem.eq).toHaveBeenCalledWith("user_id", USER);
    expect(del.delete).toHaveBeenCalled();
    expect(del.eq).toHaveBeenCalledWith("project_id", PROJECT);
    expect(del.eq).toHaveBeenCalledWith("user_id", USER);
    expect(m.revalidatePath).toHaveBeenCalledWith("/admin/clientes", "layout");
    expect(m.revalidatePath).toHaveBeenCalledWith(`/admin/proyectos/${PROJECT}`);
  });

  it.each([["client_pilot"], ["client_manager"], [null]])("membresía %j: solicitud no válida y no borra", async (role) => {
    queue.push({ table: "projects", q: project() }, { table: "organization_members", q: member(role) });
    const { removeViewerProject } = await load();
    expect(await removeViewerProject(form(ok))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(m.from).toHaveBeenCalledTimes(2);
  });

  it("proyecto inexistente: solicitud no válida y no borra", async () => {
    queue.push({ table: "projects", q: query({ error: null }, { data: null, error: null }) });
    const { removeViewerProject } = await load();
    expect(await removeViewerProject(form(ok))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(m.from).toHaveBeenCalledTimes(1);
  });
});
