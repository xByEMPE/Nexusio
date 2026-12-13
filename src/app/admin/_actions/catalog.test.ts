import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ requireAdminAction: vi.fn(), createSessionClient: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: m.revalidatePath }));
vi.mock("@/lib/inspections/admin-action", () => ({
  requireAdminAction: m.requireAdminAction,
  fail: (message: string) => ({ ok: false, message }),
  dbErrorMessage: (_e: unknown, fb: string) => fb,
}));
vi.mock("@/services/supabase/server", () => ({ createSessionClient: m.createSessionClient }));

import { ASSET_HAS_INSPECTIONS } from "@/lib/inspections/asset-messages";
import { deleteAsset, upsertAsset, upsertSite } from "./catalog";

const ID = "11111111-1111-4111-8111-111111111111";
const SITE = "22222222-2222-4222-8222-222222222222";

function client(opts: { asset?: unknown; count?: number; delError?: { code: string; message?: string; details?: string } | null; delRows?: unknown[] }) {
  const del = vi.fn();
  const upsert = vi.fn().mockResolvedValue({ error: null });
  const sb = {
    del,
    upsert,
    from: (t: string) => {
      if (t === "assets")
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: opts.asset ?? null }) }) }),
          delete: () => {
            del();
            return { eq: () => ({ select: async () => ({ data: opts.delRows ?? [{ id: ID }], error: opts.delError ?? null }) }) };
          },
        };
      if (t === "inspections") return { select: () => ({ eq: async () => ({ count: opts.count ?? 0, error: null }) }) };
      if (t === "wind_turbine_specs") return { upsert };
      throw new Error(t);
    },
  };
  return sb;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.requireAdminAction.mockResolvedValue({ ok: true });
});

describe("deleteAsset", () => {
  const asset = { id: ID, name: "WTG-01", site_id: SITE };
  it("no-admin: rechaza sin tocar la BD", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "No tienes permiso para esta acción." } });
    expect(await deleteAsset(ID, "WTG-01")).toMatchObject({ ok: false });
    expect(m.createSessionClient).not.toHaveBeenCalled();
  });
  it("confirmName no string: mensaje limpio sin tocar la BD", async () => {
    expect(await deleteAsset(ID, undefined as unknown as string)).toMatchObject({ ok: false });
    expect(m.createSessionClient).not.toHaveBeenCalled();
  });
  it("exige que el nombre coincida", async () => {
    const sb = client({ asset });
    m.createSessionClient.mockResolvedValue(sb);
    expect(await deleteAsset(ID, "otro")).toMatchObject({ ok: false });
    expect(sb.del).not.toHaveBeenCalled();
  });
  it("con inspecciones: no borra y pide eliminarlas primero", async () => {
    const sb = client({ asset, count: 3 });
    m.createSessionClient.mockResolvedValue(sb);
    expect(await deleteAsset(ID, "WTG-01")).toEqual({ ok: false, message: ASSET_HAS_INSPECTIONS });
    expect(sb.del).not.toHaveBeenCalled();
  });
  it("FK restrict en carrera: mismo mensaje", async () => {
    m.createSessionClient.mockResolvedValue(client({ asset, delError: { code: "23503" } }));
    expect(await deleteAsset(ID, "WTG-01")).toEqual({ ok: false, message: ASSET_HAS_INSPECTIONS });
  });
  it("licencia de 60 máquinas en un proyecto del parque: pide bajarla antes de quitar la turbina", async () => {
    const sb = client({ asset, delError: { code: "P0001", message: "machines_under_license", details: "60" } });
    m.createSessionClient.mockResolvedValue(sb);
    expect(await deleteAsset(ID, "WTG-01")).toEqual({
      ok: false,
      message: "La licencia de este proyecto cuenta 60 máquinas; bájala antes de quitar esta turbina.",
    });
    expect(m.revalidatePath).not.toHaveBeenCalled();
  });
  it("sin inspecciones: borra y revalida sitio, sitios y portal", async () => {
    const sb = client({ asset });
    m.createSessionClient.mockResolvedValue(sb);
    expect(await deleteAsset(ID, " WTG-01 ")).toEqual({ ok: true });
    expect(sb.del).toHaveBeenCalledOnce();
    const paths = m.revalidatePath.mock.calls.map((c) => c[0]);
    expect(paths).toEqual(expect.arrayContaining([`/admin/parques/${SITE}`, "/admin/parques", "/portal"]));
  });
});

describe("upsertAsset: Buje fuera de contrato", () => {
  it("no escribe hub_height_m aunque llegue en el formulario", async () => {
    const sb = client({ asset: null });
    const base = { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: SITE, organization_id: SITE } }) }) }) };
    m.createSessionClient.mockResolvedValue({
      from: (t: string) =>
        t === "sites"
          ? base
          : t === "assets"
            ? { update: () => ({ eq: () => ({ select: async () => ({ data: [{ id: ID }], error: null }) }) }) }
            : sb.from(t),
    });
    const fd = new FormData();
    fd.set("id", ID);
    fd.set("site_id", SITE);
    fd.set("kind", "wind_turbine");
    fd.set("name", "WTG-01");
    fd.set("blade_length_m", "52");
    fd.set("hub_height_m", "90");
    expect(await upsertAsset(fd)).toEqual({ ok: true });
    const payload = sb.upsert.mock.calls[0]![0];
    expect(payload).not.toHaveProperty("hub_height_m");
    expect(payload.blade_length_m).toBe(52);
  });
});

describe("upsertAsset: mover la turbina a otro parque", () => {
  it("licencia de 60 máquinas en el proyecto del parque de origen: mismo mensaje que al borrar", async () => {
    const site = { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: SITE, organization_id: SITE } }) }) }) };
    const err = { code: "P0001", message: "machines_under_license", details: "60" };
    m.createSessionClient.mockResolvedValue({
      from: (t: string) =>
        t === "sites" ? site : { update: () => ({ eq: () => ({ select: async () => ({ data: null, error: err }) }) }) },
    });
    const fd = new FormData();
    fd.set("id", ID);
    fd.set("site_id", SITE);
    fd.set("kind", "wind_turbine");
    fd.set("name", "WTG-01");
    expect(await upsertAsset(fd)).toEqual({
      ok: false,
      message: "La licencia de este proyecto cuenta 60 máquinas; bájala antes de quitar esta turbina.",
    });
  });
});

describe("upsertSite: parque del catálogo con sus máquinas", () => {
  const CAT = "33333333-3333-4333-8333-333333333333";
  const OTHER_ORG = "44444444-4444-4444-8444-444444444444";

  /** Doble que registra inserciones, actualizaciones y borrados; las inserciones de máquinas devuelven ids. */
  function siteDb(opts: { catalog?: boolean; specsError?: { code: string } | null; assetsError?: { code: string } | null; siteDelError?: { code: string } | null; assetsDelError?: { code: string } | null } = {}) {
    const calls: { table: string; op: string; payload?: unknown; filter?: unknown }[] = [];
    let n = 0;
    const from = (table: string) => ({
      select: () => ({
        eq: (_k: string, v: unknown) => ({
          maybeSingle: async () => ({ data: table === "organizations" && opts.catalog !== false && v === "nexus-01" ? { id: CAT } : null }),
        }),
      }),
      insert: (payload: unknown) => {
        calls.push({ table, op: "insert", payload });
        const rows = (Array.isArray(payload) ? payload : [payload]).map((r) => ({ id: `id-${++n}`, ...(r as object) }));
        const error = table === "wind_turbine_specs" ? (opts.specsError ?? null) : null;
        const selError = table === "assets" ? (opts.assetsError ?? null) : null;
        return {
          select: () => ({
            single: async () => ({ data: rows[0], error: null }),
            then: (res: (v: unknown) => unknown) =>
              Promise.resolve(selError ? { data: null, error: selError } : { data: rows, error: null }).then(res),
          }),
          then: (res: (v: unknown) => unknown) => Promise.resolve({ error }).then(res),
        };
      },
      update: (payload: unknown) => {
        calls.push({ table, op: "update", payload });
        return { eq: () => ({ select: async () => ({ data: [{ id: SITE }], error: null }) }) };
      },
      delete: () => ({
        eq: async (_k: string, v: unknown) => {
          calls.push({ table, op: "delete", filter: v });
          return { error: table === "sites" ? (opts.siteDelError ?? null) : null };
        },
        in: async (_k: string, v: unknown) => {
          calls.push({ table, op: "delete", filter: v });
          return { error: table === "assets" ? (opts.assetsDelError ?? null) : null };
        },
      }),
    });
    return { calls, from, of: (table: string, op: string) => calls.filter((c) => c.table === table && c.op === op) };
  }
  const newSite = (over: Record<string, string>) => {
    const fd = new FormData();
    fd.set("name", "La Ventosa");
    fd.set("state", "Oaxaca");
    fd.set("city", "Juchitán");
    for (const [k, v] of Object.entries(over)) fd.set(k, v);
    return fd;
  };
  const ROWS = "WTG 01 | Vestas | V136 | 82 | 136 | 66.7\nWTG 02 | Vestas | V136 | 82 | 136 | 66.7\nWTG 03 | Goldwind | GW87 | 85 | 87 | 42,5";

  it("ignora el organization_id enviado y crea el parque eólico en la organización catálogo", async () => {
    const db = siteDb();
    m.createSessionClient.mockResolvedValue(db);
    expect(await upsertSite(newSite({ organization_id: OTHER_ORG, kind: "solar_plant", machines: ROWS }))).toEqual({ ok: true });
    expect(db.of("sites", "insert")[0]!.payload).toEqual({
      organization_id: CAT,
      kind: "wind_farm",
      name: "La Ventosa",
      state: "Oaxaca",
      city: "Juchitán",
      lat: null,
      lon: null,
    });
  });

  it("con 3 renglones crea 3 máquinas con sus especificaciones", async () => {
    const db = siteDb();
    m.createSessionClient.mockResolvedValue(db);
    expect(await upsertSite(newSite({ machines: ROWS }))).toEqual({ ok: true });
    const assets = db.of("assets", "insert")[0]!.payload as Record<string, unknown>[];
    expect(assets).toHaveLength(3);
    expect(assets.every((a) => a.organization_id === CAT && a.site_id === "id-1" && a.kind === "wind_turbine")).toBe(true);
    expect(db.of("wind_turbine_specs", "insert")[0]!.payload).toEqual([
      { asset_id: "id-2", manufacturer: "Vestas", model: "V136", hub_height_m: 82, rotor_diameter_m: 136, blade_length_m: 66.7 },
      { asset_id: "id-3", manufacturer: "Vestas", model: "V136", hub_height_m: 82, rotor_diameter_m: 136, blade_length_m: 66.7 },
      { asset_id: "id-4", manufacturer: "Goldwind", model: "GW87", hub_height_m: 85, rotor_diameter_m: 87, blade_length_m: 42.5 },
    ]);
  });

  it("un renglón inválido devuelve «Línea N: …» sin crear nada", async () => {
    const db = siteDb();
    m.createSessionClient.mockResolvedValue(db);
    const r = await upsertSite(newSite({ machines: "WTG 01 | Vestas | V136\nWTG 02 | Vestas | V136 | 900" }));
    expect(r).toEqual({ ok: false, message: expect.stringContaining("Línea 2: La altura de buje debe ser un número entre 1 y 200 m.") });
    expect(db.calls).toEqual([]);
  });

  it("sin máquinas no crea el parque", async () => {
    const db = siteDb();
    m.createSessionClient.mockResolvedValue(db);
    expect(await upsertSite(newSite({}))).toEqual({ ok: false, message: "Agrega al menos una máquina." });
    expect(db.calls).toEqual([]);
  });

  it("fallan las especificaciones: se deshace y lo dice", async () => {
    const db = siteDb({ specsError: { code: "XX" } });
    m.createSessionClient.mockResolvedValue(db);
    expect(await upsertSite(newSite({ machines: ROWS }))).toEqual({
      ok: false,
      message: "No se pudo crear el parque: fallaron las especificaciones de las máquinas. No quedó nada guardado; vuelve a intentar.",
    });
    expect(db.of("assets", "delete")).toHaveLength(1);
    expect(db.of("sites", "delete")).toHaveLength(1);
  });

  it("fallan las máquinas", async () => {
    const db = siteDb({ assetsError: { code: "XX" } });
    m.createSessionClient.mockResolvedValue(db);
    expect(await upsertSite(newSite({ machines: ROWS }))).toEqual({
      ok: false,
      message: "No se pudo crear el parque: no se pudieron crear sus máquinas. No quedó nada guardado; vuelve a intentar.",
    });
    expect(db.of("sites", "delete")).toHaveLength(1);
  });

  it("la reversa falla", async () => {
    const db = siteDb({ specsError: { code: "XX" }, siteDelError: { code: "XX" } });
    m.createSessionClient.mockResolvedValue(db);
    expect(await upsertSite(newSite({ machines: ROWS }))).toEqual({
      ok: false,
      message: "No se pudo completar el alta y el parque «La Ventosa» quedó incompleto en el catálogo; revísalo en Parques o pide que se borre.",
    });
  });

  it("la reversa falla al borrar las máquinas", async () => {
    const db = siteDb({ specsError: { code: "XX" }, assetsDelError: { code: "XX" } });
    m.createSessionClient.mockResolvedValue(db);
    expect(await upsertSite(newSite({ machines: ROWS }))).toEqual({
      ok: false,
      message: "No se pudo completar el alta y el parque «La Ventosa» quedó incompleto en el catálogo; revísalo en Parques o pide que se borre.",
    });
  });

  it("numeración por defecto con 3: crea WTG 01…03 con las medidas comunes", async () => {
    const db = siteDb();
    m.createSessionClient.mockResolvedValue(db);
    const fd = newSite({ machines_default: "on", machine_count: "3", machine_manufacturer: "Vestas", machine_model: "V136", machine_rotor_diameter_m: "136" });
    expect(await upsertSite(fd)).toEqual({ ok: true });
    expect((db.of("assets", "insert")[0]!.payload as { name: string }[]).map((a) => a.name)).toEqual(["WTG 01", "WTG 02", "WTG 03"]);
    const specs = db.of("wind_turbine_specs", "insert")[0]!.payload as Record<string, unknown>[];
    expect(specs).toHaveLength(3);
    expect(specs.every((s) => s.manufacturer === "Vestas" && s.model === "V136" && s.rotor_diameter_m === 136 && s.hub_height_m === null)).toBe(true);
  });

  it("numeración por defecto con un número no válido: no escribe nada", async () => {
    const db = siteDb();
    m.createSessionClient.mockResolvedValue(db);
    for (const count of ["0", "301", "abc", ""]) {
      expect(await upsertSite(newSite({ machines_default: "on", machine_count: count }))).toEqual({
        ok: false,
        message: "El número de máquinas debe ser un entero entre 1 y 300.",
      });
    }
    expect(db.calls).toEqual([]);
  });

  it("numeración por defecto sin fabricante o sin modelo: no escribe nada", async () => {
    const db = siteDb();
    m.createSessionClient.mockResolvedValue(db);
    expect(await upsertSite(newSite({ machines_default: "on", machine_count: "3", machine_model: "V136" }))).toMatchObject({
      ok: false,
      message: expect.stringContaining("Falta el fabricante."),
    });
    expect(await upsertSite(newSite({ machines_default: "on", machine_count: "3", machine_manufacturer: "Vestas" }))).toMatchObject({
      ok: false,
      message: expect.stringContaining("Falta el modelo."),
    });
    expect(db.calls).toEqual([]);
  });

  it("si fallan las especificaciones, deshace las máquinas y el parque", async () => {
    const db = siteDb({ specsError: { code: "XX000" } });
    m.createSessionClient.mockResolvedValue(db);
    expect(await upsertSite(newSite({ machines: ROWS }))).toMatchObject({ ok: false });
    expect(db.of("assets", "delete")[0]!.filter).toEqual(["id-2", "id-3", "id-4"]);
    expect(db.of("sites", "delete")[0]!.filter).toBe("id-1");
  });

  it("sin organización catálogo: no crea nada", async () => {
    const db = siteDb({ catalog: false });
    m.createSessionClient.mockResolvedValue(db);
    expect(await upsertSite(newSite({ machines: ROWS }))).toEqual({ ok: false, message: "El catálogo de parques no está disponible." });
    expect(db.calls).toEqual([]);
  });

  it("editar no cambia la organización y no lee máquinas", async () => {
    const db = siteDb();
    m.createSessionClient.mockResolvedValue(db);
    const fd = newSite({ id: SITE, kind: "wind_farm", organization_id: OTHER_ORG, machines: "inválido" });
    expect(await upsertSite(fd)).toEqual({ ok: true });
    expect(db.of("sites", "update")[0]!.payload).toEqual({ kind: "wind_farm", name: "La Ventosa", state: "Oaxaca", city: "Juchitán", lat: null, lon: null });
    expect(db.of("assets", "insert")).toEqual([]);
  });
});
