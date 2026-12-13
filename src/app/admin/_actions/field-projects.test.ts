import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireAdminAction: vi.fn(),
  createSessionClient: vi.fn(),
  createServiceClient: vi.fn(),
  revalidatePath: vi.fn(),
  inviteWithAccess: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: m.revalidatePath }));
vi.mock("@/lib/inspections/admin-action", () => ({ requireAdminAction: m.requireAdminAction }));
vi.mock("@/lib/inspections/invite", () => ({ inviteWithAccess: m.inviteWithAccess }));
vi.mock("@/services/supabase/server", () => ({ createSessionClient: m.createSessionClient, createServiceClient: m.createServiceClient }));

import { createFieldProject, listSiteMachines } from "./field-projects";

const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CAT_ORG = u(1);
const CLIENT = u(2);
const OTHER = u(3);
const VG = u(10); // «Vicente Guerrero» del catálogo (2 modelos)
const CAT_B = u(11);
const FOREIGN_SITE = u(12); // parque de otra organización (no es del catálogo)
const CLIENT_SITE = u(13); // parque propio del cliente (datos viejos): no es del catálogo

type Row = Record<string, unknown>;

/** Doble en memoria del cliente de Supabase: filtros eq/in, límites, únicos de sitios/activos/especificaciones y embebido de specs. */
function makeDb(seed: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {
    organizations: [
      { id: CAT_ORG, name: "NEXUS", slug: "nexus-01" },
      { id: CLIENT, name: "Cliente Norte", slug: "cliente-norte" },
      { id: OTHER, name: "Otra", slug: "otra" },
    ],
    sites: [
      { id: VG, organization_id: CAT_ORG, kind: "wind_farm", name: "Vicente Guerrero", state: "Puebla", city: "Tepeaca", lat: 18.5, lon: -97.9 },
      { id: CAT_B, organization_id: CAT_ORG, kind: "wind_farm", name: "Parque B", state: "Oaxaca", city: "Juchitán", lat: null, lon: null },
      { id: FOREIGN_SITE, organization_id: OTHER, kind: "wind_farm", name: "Ajeno", state: null, city: null, lat: null, lon: null },
    ],
    assets: [
      ...[1, 2, 3].map((n) => ({ id: u(100 + n), organization_id: CAT_ORG, site_id: VG, kind: "wind_turbine", name: `WTG 0${n}`, code: `WTG0${n}`, lat: null, lon: null })),
      { id: u(104), organization_id: CAT_ORG, site_id: VG, kind: "wind_turbine", name: "WTG 04", code: "WTG04", lat: null, lon: null },
      { id: u(105), organization_id: CAT_ORG, site_id: VG, kind: "wind_turbine", name: "WTG 05", code: "WTG05", lat: null, lon: null }, // sin specs
    ],
    wind_turbine_specs: [
      ...[101, 102, 103].map((id) => ({ asset_id: u(id), manufacturer: "Vestas", model: "V136", hub_height_m: 82, blade_length_m: null, rotor_diameter_m: null })),
      { asset_id: u(104), manufacturer: "Goldwind", model: "GW87", hub_height_m: 85, blade_length_m: 42.5, rotor_diameter_m: 87, wtgm: { rev: 1 } },
    ],
    projects: [],
    project_sites: [],
    project_assignments: [],
    profiles: [],
    organization_members: [],
    ...seed,
  };
  let n = 1000;
  const log: { table: string; op: string; rows: Row[] }[] = [];
  const limits: number[] = [];

  const unique: Record<string, string[][]> = {
    sites: [["organization_id", "name"]],
    assets: [["site_id", "name"]],
    wind_turbine_specs: [["asset_id"]],
    organizations: [["slug"]],
  };

  function builder(table: string) {
    let op: "select" | "insert" | "update" = "select";
    let payload: Row | Row[] = [];
    let cols = "*";
    let wantRows = false;
    let single: "maybe" | "one" | undefined;
    let lim: number | undefined;
    const filters: ((r: Row) => boolean)[] = [];

    const exec = () => {
      const rows = tables[table] ?? [];
      if (op === "insert") {
        const incoming = (Array.isArray(payload) ? payload : [payload]).map((r) => ({ ...r }));
        for (const r of incoming) {
          for (const cols2 of unique[table] ?? []) {
            if ([...rows, ...incoming.filter((x) => x !== r)].some((x) => x !== r && cols2.every((c) => x[c] === r[c]))) {
              return { data: null, error: { code: "23505" } };
            }
          }
        }
        const added = incoming.map((r) => ({ id: u(n++), ...r }));
        rows.push(...added);
        log.push({ table, op, rows: added });
        const data = wantRows ? added : null;
        return { data: single && data ? data[0] : data, error: null };
      }
      let found = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") {
        found.forEach((r) => Object.assign(r, payload));
        log.push({ table, op, rows: found });
        return { data: wantRows ? found : null, error: null };
      }
      if (lim !== undefined) {
        limits.push(lim);
        found = found.slice(0, lim);
      }
      if (table === "assets" && cols.includes("wind_turbine_specs(")) {
        found = found.map((r) => ({ ...r, wind_turbine_specs: tables.wind_turbine_specs!.find((s) => s.asset_id === r.id) ?? null }));
      }
      if (single) return { data: found[0] ?? null, error: null };
      return { data: found, error: null };
    };

    const b = {
      select(c: string) {
        cols = c;
        if (op !== "select") wantRows = true;
        return b;
      },
      insert(p: Row | Row[]) {
        op = "insert";
        payload = p;
        return b;
      },
      update(p: Row) {
        op = "update";
        payload = p;
        return b;
      },
      eq(k: string, v: unknown) {
        filters.push((r) => r[k] === v);
        return b;
      },
      in(k: string, vs: unknown[]) {
        filters.push((r) => vs.includes(r[k]));
        return b;
      },
      order: () => b,
      limit(x: number) {
        lim = x;
        return b;
      },
      maybeSingle() {
        single = "maybe";
        return Promise.resolve(exec());
      },
      single() {
        single = "one";
        return Promise.resolve(exec());
      },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) {
        return Promise.resolve(exec()).then(res, rej);
      },
    };
    return b;
  }

  return { tables, log, limits, from: (t: string) => builder(t), inserted: (t: string) => log.filter((l) => l.table === t && l.op === "insert").flatMap((l) => l.rows) };
}

function form(over: Record<string, string> = {}) {
  const fd = new FormData();
  const base: Record<string, string> = {
    org_mode: "existing",
    organization_id: CLIENT,
    site_mode: "catalog",
    catalog_site_id: VG,
    machines: "WTG 01 | WTG01\nWTG 02 | WTG02\nWTG 04 | WTG04",
    project_name: "Inspección Vicente Guerrero",
    technician_email: "tecnico@example.com",
    ...over,
  };
  for (const [k, v] of Object.entries(base)) if (v !== "") fd.set(k, v);
  return fd;
}

let db: ReturnType<typeof makeDb>;
const use = (d: ReturnType<typeof makeDb>) => {
  db = d;
  m.createSessionClient.mockResolvedValue(d);
};

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.CATALOG_ORG_SLUG;
  m.requireAdminAction.mockResolvedValue({ viewer: {} });
  m.createServiceClient.mockReturnValue({ auth: { admin: { inviteUserByEmail: vi.fn(), getUserById: vi.fn().mockResolvedValue({ data: { user: { email_confirmed_at: "2026-01-01" } } }) } } });
  m.inviteWithAccess.mockResolvedValue({ ok: true, userId: u(900) });
  use(makeDb());
});

const specsOf = (assetId: unknown) => db.tables.wind_turbine_specs!.find((s) => s.asset_id === assetId);
const catalogAssets = (siteId: string) => db.tables.assets!.filter((a) => a.site_id === siteId);

/** La invitación (mock) deja la cuenta y su acceso como lo haría inviteWithAccess. */
let invitedN = 0;
function inviteCreatesAccount() {
  m.inviteWithAccess.mockImplementation(async (_service: unknown, _sb: unknown, input: Record<string, string>) => {
    const id = u(900 + invitedN++);
    db.tables.profiles!.push({ id, email: input.email, platform_role: input.kind === "staff" ? input.platform_role : null, is_active: true });
    if (input.kind === "client") db.tables.organization_members!.push({ organization_id: input.organization_id, user_id: id, role: input.member_role, flies: false });
    return { ok: true, userId: id };
  });
}

describe("createFieldProject con parque del catálogo (sin copia)", () => {
  beforeEach(() => {
    invitedN = 0;
    inviteCreatesAccount();
  });

  it("liga el parque del catálogo al proyecto del cliente sin crear parque ni máquinas", async () => {
    const r = await createFieldProject(form());
    expect(r.ok).toBe(true);
    expect(db.inserted("sites")).toHaveLength(0);
    expect(db.inserted("assets")).toHaveLength(0);
    expect(db.inserted("wind_turbine_specs")).toHaveLength(0);
    const project = db.tables.projects![0]!;
    expect(project.organization_id).toBe(CLIENT);
    expect(db.tables.project_sites).toEqual([expect.objectContaining({ project_id: project.id, site_id: VG })]);
    expect(r.steps.find((s) => s.key === "site")).toMatchObject({ status: "reused" });
    expect(r.steps.find((s) => s.key === "site")!.detail).toContain("catálogo");
    expect(r.steps.some((s) => (s.key as string) === "catalog")).toBe(false);
  });

  it("reenviar el formulario no duplica nada (liga, membresía, asignación)", async () => {
    await createFieldProject(form());
    const count = () => Object.fromEntries(Object.entries(db.tables).map(([k, v]) => [k, v.length]));
    const before = count();
    const r = await createFieldProject(form());
    expect(r.ok).toBe(true);
    expect(count()).toEqual(before);
    expect(m.inviteWithAccess).toHaveBeenCalledTimes(1);
    expect(r.steps.find((s) => s.key === "link")).toMatchObject({ status: "reused" });
    expect(r.steps.find((s) => s.key === "assignment")).toMatchObject({ status: "reused" });
  });

  it("nunca agrega máquinas a un parque del catálogo: la lista de turbinas se ignora y el proyecto incluye todas", async () => {
    // «WTG-01» (errata de «WTG 01») y «WTG 99» no existen en el parque: no se crean
    const r = await createFieldProject(form({ machines: "WTG-01\nWTG 99", manufacturer: "Genérico" }));
    expect(r.ok).toBe(true);
    expect(db.inserted("assets")).toHaveLength(0);
    expect(db.inserted("wind_turbine_specs")).toHaveLength(0);
    expect(catalogAssets(VG)).toHaveLength(5);
    expect(r.steps.find((s) => s.key === "turbines")).toMatchObject({ status: "reused", detail: "El proyecto incluye las 5 máquinas del parque." });
  });

  it("con un parque del catálogo no exige lista de turbinas", async () => {
    const r = await createFieldProject(form({ machines: "" }));
    expect(r.ok).toBe(true);
    expect(db.tables.project_sites![0]!.site_id).toBe(VG);
  });

  it("cliente = catálogo con su parque (modo existente): tampoco crea máquinas", async () => {
    const r = await createFieldProject(form({ organization_id: CAT_ORG, site_mode: "existing", catalog_site_id: "", site_id: VG, machines: "WTG 99" }));
    expect(r.ok).toBe(true);
    expect(db.inserted("assets")).toHaveLength(0);
    expect(db.tables.project_sites![0]!.site_id).toBe(VG);
  });

  it("organización nueva: el proyecto se liga al parque del catálogo, sin copiarlo", async () => {
    const r = await createFieldProject(form({ org_mode: "new", organization_id: "", org_name: "Cliente Sur", org_slug: "cliente-sur" }));
    expect(r.ok).toBe(true);
    const org = db.tables.organizations!.find((o) => o.slug === "cliente-sur")!;
    expect(db.tables.sites!.some((s) => s.organization_id === org.id)).toBe(false);
    expect(db.tables.project_sites![0]!.site_id).toBe(VG);
    expect(db.tables.organization_members).toEqual([expect.objectContaining({ organization_id: org.id, role: "client_pilot" })]);
  });

  it("un mismo parque del catálogo puede ligarse a proyectos de dos clientes", async () => {
    expect((await createFieldProject(form())).ok).toBe(true);
    const r = await createFieldProject(form({ organization_id: OTHER, technician_email: "otro@example.com" }));
    expect(r.ok).toBe(true);
    expect(db.tables.project_sites!.map((l) => l.site_id)).toEqual([VG, VG]);
    expect(db.inserted("sites")).toHaveLength(0);
  });

  it("misma organización del catálogo: reutiliza el parque y sus máquinas", async () => {
    const r = await createFieldProject(form({ organization_id: CAT_ORG, machines: "WTG 01\nWTG 02" }));
    expect(r.ok).toBe(true);
    expect(db.inserted("sites")).toHaveLength(0);
    expect(db.inserted("assets")).toHaveLength(0);
    expect(db.tables.project_sites![0]!.site_id).toBe(VG);
  });

  it("rechaza un catalog_site_id que no es un uuid, sin tocar la base", async () => {
    const r = await createFieldProject(form({ catalog_site_id: "no-es-uuid" }));
    expect(r.ok).toBe(false);
    expect(db.log).toHaveLength(0);
  });

  it("rechaza un parque de otra organización (no del catálogo) y uno inexistente", async () => {
    use(makeDb({ sites: [...makeDb().tables.sites!, { id: CLIENT_SITE, organization_id: CLIENT, kind: "wind_farm", name: "Propio" }] }));
    for (const id of [FOREIGN_SITE, u(77), CLIENT_SITE]) {
      const r = await createFieldProject(form({ catalog_site_id: id }));
      expect(r.ok).toBe(false);
      expect(!r.ok && r.message).toContain("no pertenece al catálogo");
    }
    expect(db.inserted("sites")).toHaveLength(0);
    expect(db.inserted("assets")).toHaveLength(0);
    expect(db.inserted("projects")).toHaveLength(0);
  });

  it("el slug del catálogo es configurable con CATALOG_ORG_SLUG", async () => {
    process.env.CATALOG_ORG_SLUG = "otra";
    // «Vicente Guerrero» ya no es del catálogo; sí lo es el parque de la organización «otra»
    expect((await createFieldProject(form())).ok).toBe(false);
    const r = await createFieldProject(form({ catalog_site_id: FOREIGN_SITE, machines: "WTG-X" }));
    expect(r.ok).toBe(true);
    expect(db.tables.project_sites![0]!.site_id).toBe(FOREIGN_SITE);
    expect(db.inserted("assets")).toHaveLength(0);
  });

  it("sin organización de catálogo: lo informa", async () => {
    process.env.CATALOG_ORG_SLUG = "no-existe";
    for (const over of [{}, { site_mode: "new", catalog_site_id: "", site_name: "Nuevo", machines: "N-1 | Vestas | V136" }] as Record<string, string>[]) {
      const r = await createFieldProject(form(over));
      expect(r.ok).toBe(false);
      expect(!r.ok && r.message).toContain("catálogo de parques no está disponible");
    }
  });

  it("no admin: rechaza sin abrir cliente", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "x" } });
    expect(await createFieldProject(form())).toMatchObject({ ok: false });
    expect(m.createSessionClient).not.toHaveBeenCalled();
  });
});

describe("createFieldProject con «Nuevo parque»", () => {
  beforeEach(() => {
    invitedN = 0;
    inviteCreatesAccount();
  });
  const ROWS = "V-1 | Acciona | AW116 | 90 | 116 | 56,7\nV-2 | Acciona | AW116";
  const nuevo = (over: Record<string, string> = {}) =>
    form({ site_mode: "new", catalog_site_id: "", site_name: "La Ventosa", site_state: "Oaxaca", site_city: "Juchitán", site_lat: "16.5", machines: ROWS, ...over });

  it("crea el parque en la organización catálogo con sus máquinas y lo liga al proyecto del cliente", async () => {
    const r = await createFieldProject(nuevo());
    expect(r.ok).toBe(true);
    const site = db.inserted("sites")[0]!;
    expect(site).toMatchObject({ organization_id: CAT_ORG, kind: "wind_farm", name: "La Ventosa", state: "Oaxaca", city: "Juchitán", lat: 16.5 });
    const assets = catalogAssets(site.id as string);
    expect(assets.map((a) => [a.name, a.organization_id])).toEqual([
      ["V-1", CAT_ORG],
      ["V-2", CAT_ORG],
    ]);
    expect(specsOf(assets[0]!.id)).toMatchObject({ manufacturer: "Acciona", model: "AW116", hub_height_m: 90, rotor_diameter_m: 116, blade_length_m: 56.7 });
    expect(specsOf(assets[1]!.id)).toMatchObject({ manufacturer: "Acciona", model: "AW116", hub_height_m: null, rotor_diameter_m: null, blade_length_m: null });
    expect(db.tables.project_sites).toEqual([expect.objectContaining({ site_id: site.id })]);
    expect(db.tables.sites!.some((s) => s.organization_id === CLIENT)).toBe(false);
  });

  it("sin estado ni municipio los deja vacíos; sin máquinas se rechaza sin tocar la base", async () => {
    expect((await createFieldProject(nuevo({ site_state: "", site_city: "" }))).ok).toBe(true);
    expect(db.inserted("sites")[0]).toMatchObject({ state: null, city: null });
    use(makeDb());
    const r = await createFieldProject(nuevo({ machines: "" }));
    expect(r).toMatchObject({ ok: false, message: "Agrega al menos una máquina." });
    expect(db.log).toHaveLength(0);
  });

  it("un renglón inválido: «Línea N: …» sin tocar la base", async () => {
    const r = await createFieldProject(nuevo({ machines: "V-1 | Acciona | AW116\nV-2 | Acciona" }));
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("Línea 2: Falta el modelo.") });
    expect(db.log).toHaveLength(0);
  });

  it("reenviar no duplica el parque ni sus máquinas", async () => {
    await createFieldProject(nuevo());
    const r = await createFieldProject(nuevo());
    expect(r.ok).toBe(true);
    expect(db.inserted("sites")).toHaveLength(1);
    expect(db.inserted("assets")).toHaveLength(2);
    expect(db.tables.project_sites).toHaveLength(1);
    expect(r.steps.find((s) => s.key === "turbines")).toMatchObject({ status: "reused" });
    expect(db.inserted("wind_turbine_specs")).toHaveLength(2);
  });

  it("reenviar tras fallar las especificaciones: completa solo las que faltan", async () => {
    use(
      makeDb({
        sites: [{ id: u(20), organization_id: CAT_ORG, kind: "wind_farm", name: "La Ventosa", state: null, city: null, lat: null, lon: null }],
        assets: ["V-1", "V-2"].map((name, i) => ({ id: u(30 + i), organization_id: CAT_ORG, site_id: u(20), kind: "wind_turbine", name, code: null, lat: null, lon: null })),
        wind_turbine_specs: [{ asset_id: u(30), manufacturer: "Otro", model: "X", hub_height_m: null, blade_length_m: null, rotor_diameter_m: null }],
      }),
    );
    expect((await createFieldProject(nuevo())).ok).toBe(true);
    expect(db.inserted("assets")).toHaveLength(0);
    expect(db.inserted("wind_turbine_specs")).toEqual([expect.objectContaining({ asset_id: u(31), manufacturer: "Acciona", model: "AW116" })]);
    expect(specsOf(u(30))).toMatchObject({ manufacturer: "Otro" });
  });

  it("nombre de un parque del catálogo sin máquinas (intento fallido): lo reutiliza y crea las máquinas", async () => {
    use(makeDb({ sites: [{ id: u(20), organization_id: CAT_ORG, kind: "wind_farm", name: "La Ventosa", state: null, city: null, lat: null, lon: null }] }));
    const r = await createFieldProject(nuevo());
    expect(r.ok).toBe(true);
    expect(db.inserted("sites")).toHaveLength(0);
    expect(catalogAssets(u(20)).map((a) => a.name)).toEqual(["V-1", "V-2"]);
    expect(db.inserted("wind_turbine_specs")).toHaveLength(2);
    expect(db.tables.project_sites).toEqual([expect.objectContaining({ site_id: u(20) })]);
  });

  it("nombre de un parque del catálogo con otras máquinas: falla sin escribir nada (ni el cliente nuevo)", async () => {
    const r = await createFieldProject(
      nuevo({ site_name: "Vicente Guerrero", org_mode: "new", organization_id: "", org_name: "Cliente Sur", org_slug: "cliente-sur" }),
    );
    expect(r.ok).toBe(false);
    expect(r.steps.at(-1)).toMatchObject({ key: "site", status: "failed", detail: "Ya existe un parque con ese nombre en el catálogo; escógelo de la lista." });
    expect(db.log).toHaveLength(0);
  });

  it("numeración por defecto: crea WTG 01…N con las medidas comunes", async () => {
    const r = await createFieldProject(
      nuevo({ machines: "", machines_default: "on", machine_count: "3", machine_manufacturer: "Vestas", machine_model: "V136", machine_hub_height_m: "82" }),
    );
    expect(r.ok).toBe(true);
    const site = db.inserted("sites")[0]!;
    const assets = catalogAssets(site.id as string);
    expect(assets.map((a) => a.name)).toEqual(["WTG 01", "WTG 02", "WTG 03"]);
    expect(assets.every((a) => specsOf(a.id)?.manufacturer === "Vestas" && specsOf(a.id)?.hub_height_m === 82)).toBe(true);
  });

  it("numeración por defecto con un número no válido: se rechaza sin tocar la base", async () => {
    const r = await createFieldProject(nuevo({ machines_default: "on", machine_count: "0" }));
    expect(r).toMatchObject({ ok: false, message: "El número de máquinas debe ser un entero entre 1 y 300." });
    expect(db.log).toHaveLength(0);
  });

  it("numeración por defecto sin fabricante o sin modelo: se rechaza sin tocar la base", async () => {
    const r1 = await createFieldProject(nuevo({ machines: "", machines_default: "on", machine_count: "3", machine_model: "V136" }));
    expect(r1).toMatchObject({ ok: false, message: expect.stringContaining("Falta el fabricante.") });
    const r2 = await createFieldProject(nuevo({ machines: "", machines_default: "on", machine_count: "3", machine_manufacturer: "Vestas" }));
    expect(r2).toMatchObject({ ok: false, message: expect.stringContaining("Falta el modelo.") });
    expect(db.log).toHaveLength(0);
  });
});

describe("createFieldProject: pilotos del cliente", () => {
  beforeEach(() => {
    invitedN = 0;
    inviteCreatesAccount();
  });
  const PILOT = u(500);
  const MANAGER = u(501);
  const VIEWER = u(502);
  const people = (members: Row[], profiles: Row[] = []) =>
    use(
      makeDb({
        profiles: [
          { id: PILOT, email: "piloto@cliente.com", platform_role: null, is_active: true },
          { id: MANAGER, email: "gerente@cliente.com", platform_role: null, is_active: true },
          { id: VIEWER, email: "lector@cliente.com", platform_role: null, is_active: true },
          ...profiles,
        ],
        organization_members: members,
      }),
    );
  const assigned = () => db.tables.project_assignments!.map((a) => a.user_id);

  it("correo nuevo: se invita como client_pilot del cliente (sin rol de plataforma) y queda asignado", async () => {
    const r = await createFieldProject(form({ technician_email: "nuevo@cliente.com", technician_name: "Nuevo Piloto" }));
    expect(r.ok).toBe(true);
    expect(m.inviteWithAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      email: "nuevo@cliente.com",
      full_name: "Nuevo Piloto",
      kind: "client",
      organization_id: CLIENT,
      member_role: "client_pilot",
    });
    const profile = db.tables.profiles!.find((p) => p.email === "nuevo@cliente.com")!;
    expect(profile.platform_role).toBeNull();
    expect(assigned()).toEqual([profile.id]);
    expect(r.ok && r.invited).toBe(true);
  });

  it("ya es piloto del cliente: se reutiliza y se asigna, sin invitar", async () => {
    people([{ organization_id: CLIENT, user_id: PILOT, role: "client_pilot", flies: false }]);
    const r = await createFieldProject(form({ technician_email: "piloto@cliente.com" }));
    expect(r.ok).toBe(true);
    expect(m.inviteWithAccess).not.toHaveBeenCalled();
    expect(assigned()).toEqual([PILOT]);
    expect(db.tables.organization_members).toHaveLength(1);
  });

  it("es Gerente del cliente: queda con flies = true y asignado; reenviar no duplica", async () => {
    people([{ organization_id: CLIENT, user_id: MANAGER, role: "client_manager", flies: false }]);
    const r = await createFieldProject(form({ technician_email: "gerente@cliente.com" }));
    expect(r.ok).toBe(true);
    expect(db.tables.organization_members).toEqual([expect.objectContaining({ user_id: MANAGER, role: "client_manager", flies: true })]);
    expect(assigned()).toEqual([MANAGER]);
    expect(m.inviteWithAccess).not.toHaveBeenCalled();
    expect((await createFieldProject(form({ technician_email: "gerente@cliente.com" }))).ok).toBe(true);
    expect(assigned()).toEqual([MANAGER]);
    expect(db.tables.organization_members).toHaveLength(1);
  });

  it("es Lector del cliente: falla con el mensaje de Accesos, antes de crear el proyecto", async () => {
    people([{ organization_id: CLIENT, user_id: VIEWER, role: "client_viewer", flies: false }]);
    const r = await createFieldProject(form({ technician_email: "lector@cliente.com" }));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toContain("Esta persona es Lector de este cliente; cámbiala a piloto en Accesos.");
    expect(db.inserted("projects")).toHaveLength(0);
    expect(db.tables.project_assignments).toHaveLength(0);
  });

  it("es miembro de otro cliente o personal de NEXUS: falla (una persona, un solo lado)", async () => {
    people([{ organization_id: OTHER, user_id: PILOT, role: "client_pilot", flies: false }], [
      { id: u(503), email: "tecnico@nexus.com", platform_role: "technician", is_active: true },
    ]);
    for (const email of ["piloto@cliente.com", "tecnico@nexus.com"]) {
      const r = await createFieldProject(form({ technician_email: email }));
      expect(r.ok).toBe(false);
    }
    expect(m.inviteWithAccess).not.toHaveBeenCalled();
    expect(db.inserted("projects")).toHaveLength(0);
  });

  it("el personal adicional con correo también queda como piloto del cliente", async () => {
    people([{ organization_id: CLIENT, user_id: MANAGER, role: "client_manager", flies: false }]);
    const fd = form({ technician_email: "nuevo@cliente.com" });
    fd.append("staff_name", "Gerente Uno");
    fd.append("staff_role", "assistant");
    fd.append("staff_email", "gerente@cliente.com");
    fd.append("staff_name", "Otra Piloto");
    fd.append("staff_role", "pilot");
    fd.append("staff_email", "otra@cliente.com");
    const r = await createFieldProject(fd);
    expect(r.ok).toBe(true);
    expect(m.inviteWithAccess).toHaveBeenCalledTimes(2);
    expect(m.inviteWithAccess.mock.calls.every((c) => c[2].kind === "client" && c[2].member_role === "client_pilot")).toBe(true);
    expect(db.tables.organization_members!.find((x) => x.user_id === MANAGER)!.flies).toBe(true);
    expect(assigned()).toHaveLength(3);
  });

  it("cliente nuevo y piloto de otro cliente: falla sin crear el cliente", async () => {
    people([{ organization_id: OTHER, user_id: PILOT, role: "client_pilot", flies: false }]);
    const r = await createFieldProject(
      form({ org_mode: "new", organization_id: "", org_name: "Cliente Sur", org_slug: "cliente-sur", technician_email: "piloto@cliente.com" }),
    );
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toContain("Ese correo ya pertenece a otro cliente");
    expect(db.inserted("organizations")).toHaveLength(0);
    expect(db.inserted("projects")).toHaveLength(0);
  });

  const pending = (email_confirmed_at: string | null = null) => {
    const invite = vi.fn().mockResolvedValue({ error: null });
    m.createServiceClient.mockReturnValue({ auth: { admin: { inviteUserByEmail: invite, getUserById: vi.fn().mockResolvedValue({ data: { user: { email_confirmed_at } } }) } } });
    return invite;
  };
  const technicianStep = (r: Awaited<ReturnType<typeof createFieldProject>>) => r.steps.find((s) => s.key === "technician")!;

  it("ya es piloto del cliente y no aceptó la invitación: se reenvía", async () => {
    people([{ organization_id: CLIENT, user_id: PILOT, role: "client_pilot", flies: false }]);
    const invite = pending();
    const r = await createFieldProject(form({ technician_email: "piloto@cliente.com" }));
    expect(r.ok).toBe(true);
    expect(invite).toHaveBeenCalledWith("piloto@cliente.com", { data: { full_name: "piloto" } });
    expect(technicianStep(r).detail).toBe("La cuenta piloto@cliente.com aún no aceptó la invitación; se reenvió.");
    expect(r.ok && r.invited).toBe(true);
  });

  it("Gerente del cliente con invitación pendiente: vuela, se reenvía y el detalle lo dice", async () => {
    people([{ organization_id: CLIENT, user_id: MANAGER, role: "client_manager", flies: false }]);
    const invite = pending();
    const r = await createFieldProject(form({ technician_email: "gerente@cliente.com" }));
    expect(r.ok).toBe(true);
    expect(db.tables.organization_members!.find((x) => x.user_id === MANAGER)!.flies).toBe(true);
    expect(invite).toHaveBeenCalledWith("gerente@cliente.com", { data: { full_name: "gerente" } });
    expect(technicianStep(r).detail).toBe("La cuenta gerente@cliente.com aún no aceptó la invitación; se reenvió. También vuela.");
    expect(r.ok && r.invited).toBe(true);
  });

  it("Gerente con invitación pendiente y falla marcar que vuela: no se reenvía el correo", async () => {
    people([{ organization_id: CLIENT, user_id: MANAGER, role: "client_manager", flies: false }]);
    const invite = pending();
    const realFrom = db.from;
    db.from = (t: string) => {
      const b = realFrom(t);
      if (t !== "organization_members") return b;
      const upd = b.update.bind(b);
      b.update = ((p: Row) => {
        const u2 = upd(p);
        u2.then = ((res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: "XX" } }).then(res)) as typeof u2.then;
        return u2;
      }) as typeof b.update;
      return b;
    };
    m.createSessionClient.mockResolvedValue(db);
    const r = await createFieldProject(form({ technician_email: "gerente@cliente.com" }));
    expect(invite).not.toHaveBeenCalled();
    expect(r.ok).toBe(false);
  });

  it("reenvío fallido: el alta sigue con aviso", async () => {
    people([{ organization_id: CLIENT, user_id: PILOT, role: "client_pilot", flies: false }]);
    const invite = pending();
    invite.mockResolvedValue({ error: { message: "boom" } });
    const r = await createFieldProject(form({ technician_email: "piloto@cliente.com" }));
    expect(r.ok).toBe(true);
    expect(technicianStep(r).detail).toBe("La cuenta piloto@cliente.com existe, pero aún no aceptó la invitación.");
    expect(r.ok && r.warnings.join(" ")).toContain("no se pudo reenviar");
    expect(assigned()).toEqual([PILOT]);
  });

  it("piloto que ya aceptó la invitación: no se reenvía", async () => {
    people([{ organization_id: CLIENT, user_id: PILOT, role: "client_pilot", flies: false }]);
    const invite = pending("2026-01-01");
    expect((await createFieldProject(form({ technician_email: "piloto@cliente.com" }))).ok).toBe(true);
    expect(invite).not.toHaveBeenCalled();
  });

  it("piloto del cliente desactivado: se activa y se asigna", async () => {
    people([{ organization_id: CLIENT, user_id: u(504), role: "client_pilot", flies: false }], [
      { id: u(504), email: "baja@cliente.com", platform_role: null, is_active: false },
    ]);
    const r = await createFieldProject(form({ technician_email: "baja@cliente.com" }));
    expect(r.ok).toBe(true);
    expect(db.tables.profiles!.find((p) => p.id === u(504))!.is_active).toBe(true);
    expect(technicianStep(r).detail).toContain("Se activó la cuenta.");
    expect(assigned()).toEqual([u(504)]);
  });

  it("proyecto del propio NEXUS (cliente = catálogo): el piloto se da de alta como técnico, sin error", async () => {
    const r = await createFieldProject(form({ organization_id: CAT_ORG, technician_email: "tecnico@nexus.com" }));
    expect(r.ok).toBe(true);
    expect(m.inviteWithAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ kind: "staff", platform_role: "technician" }));
    expect(db.tables.organization_members).toHaveLength(0);
    expect(assigned()).toHaveLength(1);
  });

  it("proyecto del propio NEXUS con un técnico existente: se reutiliza", async () => {
    people([], [{ id: u(503), email: "tecnico@nexus.com", platform_role: "technician", is_active: true }]);
    const r = await createFieldProject(form({ organization_id: CAT_ORG, technician_email: "tecnico@nexus.com" }));
    expect(r.ok).toBe(true);
    expect(m.inviteWithAccess).not.toHaveBeenCalled();
    expect(assigned()).toEqual([u(503)]);
  });
});

describe("listSiteMachines", () => {
  it("no admin: no abre cliente", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "x" } });
    expect(await listSiteMachines(VG)).toMatchObject({ ok: false });
    expect(m.createSessionClient).not.toHaveBeenCalled();
  });

  it("id no válido: rechaza sin abrir cliente", async () => {
    expect(await listSiteMachines("abc")).toMatchObject({ ok: false });
    expect(m.createSessionClient).not.toHaveBeenCalled();
  });

  it("devuelve las máquinas con su fabricante, modelo y buje", async () => {
    const r = await listSiteMachines(VG);
    expect(r.ok && r.truncated).toBe(false);
    expect(r.ok && r.machines.map((x) => x.name)).toEqual(["WTG 01", "WTG 02", "WTG 03", "WTG 04", "WTG 05"]);
    expect(r.ok && r.machines[3]).toEqual({ name: "WTG 04", code: "WTG04", manufacturer: "Goldwind", model: "GW87", hub_height_m: 85 });
    expect(r.ok && r.machines[4]).toMatchObject({ manufacturer: null, model: null, hub_height_m: null });
  });

  it("limita el tamaño: pide 301 y devuelve 300 con el aviso de que hubo más", async () => {
    const many = Array.from({ length: 305 }, (_, i) => ({ id: u(5000 + i), organization_id: CAT_ORG, site_id: CAT_B, kind: "wind_turbine", name: `WTG ${i + 1}`, code: null }));
    use(makeDb({ assets: many }));
    const r = await listSiteMachines(CAT_B);
    expect(db.limits).toEqual([301]);
    expect(r.ok && r.machines).toHaveLength(300);
    expect(r.ok && r.truncated).toBe(true);
    // Orden natural: «WTG 2» antes que «WTG 10»
    expect(r.ok && r.machines.slice(0, 3).map((x) => x.name)).toEqual(["WTG 1", "WTG 2", "WTG 3"]);
  });
});
