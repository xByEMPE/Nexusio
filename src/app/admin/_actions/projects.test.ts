import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireAdminAction: vi.fn(),
  createSessionClient: vi.fn(),
  revalidateProjectPaths: vi.fn(),
  from: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/inspections/admin-action", () => ({
  requireAdminAction: m.requireAdminAction,
  dbErrorMessage: (_e: unknown, fb: string) => fb,
  fail: (message: string) => ({ ok: false, message }),
}));
vi.mock("@/lib/inspections/revalidate", () => ({ revalidateProjectPaths: m.revalidateProjectPaths }));
vi.mock("@/services/supabase/server", () => ({ createSessionClient: m.createSessionClient }));

import { unlinkProjectSite } from "./projects";

type Res = { data?: unknown; error: { code?: string; message?: string; details?: string } | null };

const PROJECT = "11111111-1111-4111-8111-111111111111";
const SITE = "22222222-2222-4222-8222-222222222222";

/** Consulta encadenable: cada método devuelve la misma consulta; `await` y `maybeSingle` dan `result`. */
function query(result: Res) {
  const q: Record<string, unknown> = {};
  for (const k of ["select", "eq", "neq", "delete"]) q[k] = vi.fn(() => q);
  q.maybeSingle = vi.fn(async () => result);
  q.then = (ok: (v: Res) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(result).then(ok, ko);
  return q as Record<"select" | "eq" | "neq" | "delete" | "maybeSingle", ReturnType<typeof vi.fn>>;
}

let tables: Record<string, ReturnType<typeof query>[]>;
const useTable = (name: string, ...qs: ReturnType<typeof query>[]) => (tables[name] = qs);

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeEach(() => {
  vi.clearAllMocks();
  tables = {};
  m.requireAdminAction.mockResolvedValue({ viewer: { user: { id: "admin" } } });
  m.from.mockImplementation((t: string) => {
    const q = tables[t]?.shift();
    if (!q) throw new Error(`tabla sin preparar: ${t}`);
    return q;
  });
  m.createSessionClient.mockResolvedValue({ from: m.from });
});

const link = { project_id: PROJECT, site_id: SITE };
const underLicense = (details?: string) => ({ code: "P0001", message: "machines_under_license", ...(details !== undefined ? { details } : {}) });

describe("unlinkProjectSite", () => {
  it("quita el parque y revalida el proyecto", async () => {
    const del = query({ error: null });
    useTable("project_sites", del);
    expect(await unlinkProjectSite(form(link))).toEqual({ ok: true });
    expect(del.delete).toHaveBeenCalled();
    expect(m.revalidateProjectPaths).toHaveBeenCalledWith(PROJECT);
  });

  it("licencia de 60 máquinas: pide bajarla antes de quitar el parque", async () => {
    useTable("project_sites", query({ error: underLicense("60") }));
    expect(await unlinkProjectSite(form(link))).toEqual({
      ok: false,
      message: "La licencia de este proyecto cuenta 60 máquinas; bájala antes de quitar este parque.",
    });
    expect(m.revalidateProjectPaths).not.toHaveBeenCalled();
  });

  it("error sin detalle: N sale de la licencia del proyecto", async () => {
    useTable("project_sites", query({ error: underLicense() }));
    const lic = query({ data: { machines_total: 60 }, error: null });
    useTable("licenses", lic);
    expect(await unlinkProjectSite(form(link))).toEqual({
      ok: false,
      message: "La licencia de este proyecto cuenta 60 máquinas; bájala antes de quitar este parque.",
    });
    expect(lic.eq).toHaveBeenCalledWith("project_id", PROJECT);
  });
});
