import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const ID = "3f0c9d3e-6c0e-4a43-9d57-3a8c5a1a2b11";
const SITE = "https://nexus.test";

type Finding = { id: string; project_id: string; inspection_id: string; capture_id: string | null };
const state = {
  enabled: true,
  viewer: null as { platformRole: string | null } | null,
  finding: null as Finding | null,
  queried: [] as string[],
};

vi.mock("@/lib/inspections/flag", () => ({ inspectionsEnabled: () => state.enabled }));
const getViewer = vi.fn(async () => state.viewer);
vi.mock("@/lib/auth/viewer", () => ({ getViewer: () => getViewer() }));
vi.mock("@/services/supabase/server", () => ({
  createSessionClient: vi.fn(async () => ({
    from: (table: string) => ({
      select: () => ({
        eq: (_c: string, id: string) => ({
          maybeSingle: async () => {
            state.queried.push(`${table}:${id}`);
            return { data: state.finding, error: null };
          },
        }),
      }),
    }),
  })),
}));

import { GET } from "./route";

const call = (id: string) =>
  GET(new NextRequest(`http://0.0.0.0:3000/r/dano/${id}`, { headers: { host: "0.0.0.0:3000" } }), {
    params: Promise.resolve({ findingId: id }),
  });

describe("GET /r/dano/[findingId]", () => {
  const saved = process.env.SITE_URL;
  beforeEach(() => {
    process.env.SITE_URL = SITE;
    state.enabled = true;
    state.viewer = { platformRole: null };
    state.finding = { id: ID, project_id: "p1", inspection_id: "i1", capture_id: "c1" };
    state.queried = [];
    getViewer.mockClear();
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.SITE_URL;
    else process.env.SITE_URL = saved;
  });

  it("id que no es uuid → 404 sin pedir la sesión", async () => {
    const res = await call("../../admin");
    expect(res.status).toBe(404);
    expect(getViewer).not.toHaveBeenCalled();
  });

  it("módulo apagado → 404", async () => {
    state.enabled = false;
    expect((await call(ID)).status).toBe(404);
  });

  it("sin sesión → 303 al login del portal con next de vuelta (origen público)", async () => {
    state.viewer = null;
    const res = await call(ID);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${SITE}/portal/login?next=%2Fr%2Fdano%2F${ID}`);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(state.queried).toEqual([]);
  });

  it("daño que RLS no deja ver → 404", async () => {
    state.finding = null;
    const res = await call(ID);
    expect(res.status).toBe(404);
    expect(state.queried).toEqual([`findings:${ID}`]);
  });

  it("personal de NEXUS → visor de admin con dano y foto", async () => {
    state.viewer = { platformRole: "technician" };
    const res = await call(ID);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${SITE}/admin/proyectos/p1/inspecciones/i1/visor?dano=${ID}&foto=c1`);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("cliente → visor del portal con dano y foto", async () => {
    const res = await call(ID);
    expect(res.headers.get("location")).toBe(`${SITE}/portal/proyectos/p1/inspecciones/i1/visor?dano=${ID}&foto=c1`);
  });

  it("daño sobre reconstrucción (sin captura) → solo dano", async () => {
    state.finding = { ...state.finding!, capture_id: null };
    const res = await call(ID);
    expect(res.headers.get("location")).toBe(`${SITE}/portal/proyectos/p1/inspecciones/i1/visor?dano=${ID}`);
  });
});
