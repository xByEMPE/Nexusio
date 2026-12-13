import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireStaffAction: vi.fn(),
  createSessionClient: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/inspections/admin-action", () => ({
  requireStaffAction: m.requireStaffAction,
  fail: (message: string) => ({ ok: false, message }),
}));
vi.mock("@/services/supabase/server", () => ({ createSessionClient: m.createSessionClient }));

import { reopenInspectionUpload, setRequiredBlades } from "./upload-closure";

const P = "11111111-1111-4111-8111-111111111111";
const I = "22222222-2222-4222-8222-222222222222";
const A = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  vi.clearAllMocks();
  m.requireStaffAction.mockResolvedValue({ viewer: {} });
  m.createSessionClient.mockResolvedValue({ rpc: m.rpc });
  m.rpc.mockResolvedValue({ data: null, error: null });
});

const form = (o: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, v);
  return fd;
};

describe("reopenInspectionUpload", () => {
  it("uuid inválido falla sin llamar la RPC", async () => {
    const r = await reopenInspectionUpload(form({ project_id: "x", inspection_id: I }));
    expect(r.ok).toBe(false);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it("un usuario cliente recibe error", async () => {
    m.requireStaffAction.mockResolvedValue({ error: { ok: false, message: "No tienes permiso para esta acción." } });
    const r = await reopenInspectionUpload(form({ project_id: P, inspection_id: I }));
    expect(r.ok).toBe(false);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it("caso feliz llama la RPC", async () => {
    const r = await reopenInspectionUpload(form({ project_id: P, inspection_id: I }));
    expect(r).toEqual({ ok: true });
    expect(m.rpc).toHaveBeenCalledWith("reopen_inspection_upload", { p_inspection: I });
  });
  it("traduce el error de la base", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "inspection_deleting" } });
    const r = await reopenInspectionUpload(form({ project_id: P, inspection_id: I }));
    expect(r).toEqual({ ok: false, message: "La inspección se está eliminando." });
  });
});

describe("setRequiredBlades", () => {
  it("sin casillas pide marcar una", async () => {
    const r = await setRequiredBlades(form({ project_id: P, asset_id: A }));
    expect(r).toEqual({ ok: false, message: "Marca al menos una pala." });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it("con A y B llama la RPC", async () => {
    const r = await setRequiredBlades(form({ project_id: P, asset_id: A, blade_A: "on", blade_B: "on" }));
    expect(r).toEqual({ ok: true });
    expect(m.rpc).toHaveBeenCalledWith("set_turbine_required_blades", { p_project: P, p_asset: A, p_blades: ["A", "B"] });
  });
});
