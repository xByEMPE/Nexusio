import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireAdminAction: vi.fn(),
  createServiceClient: vi.fn(),
  createAnonClient: vi.fn(),
  createSessionClient: vi.fn(),
  maybeSingle: vi.fn(),
  getUserById: vi.fn(),
  inviteUserByEmail: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  from: vi.fn(),
}));

const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/inspections/admin-action", () => ({
  requireAdminAction: m.requireAdminAction,
  dbErrorMessage: (_e: unknown, fb: string) => fb,
  fail: (message: string) => ({ ok: false, message }),
}));
vi.mock("@/lib/inspections/invite", () => ({ inviteWithAccess: vi.fn() }));
vi.mock("@/services/supabase/server", () => ({
  createServiceClient: m.createServiceClient,
  createAnonClient: m.createAnonClient,
  createSessionClient: m.createSessionClient,
}));

const ID = "11111111-1111-4111-8111-111111111111";
const fd = (id: string | null = ID) => {
  const f = new FormData();
  if (id !== null) f.set("user_id", id);
  return f;
};
const NOW = Date.parse("2026-11-18T12:00:00Z");

async function load() {
  vi.resetModules();
  return (await import("./users")).resendAccess;
}

const authUser = (over: Record<string, unknown> = {}) => ({
  data: { user: { id: ID, email: "tec@ejemplo.mx", email_confirmed_at: "2026-11-01T00:00:00Z", invited_at: "2026-11-01T00:00:00Z", ...over } },
  error: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  m.requireAdminAction.mockResolvedValue({ viewer: { user: { id: "admin" } } });
  m.maybeSingle.mockResolvedValue({ data: { id: ID, email: "tec@ejemplo.mx", full_name: "Tec Uno", is_active: true }, error: null });
  m.from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: m.maybeSingle }) }) });
  m.getUserById.mockResolvedValue(authUser());
  m.inviteUserByEmail.mockResolvedValue({ data: { user: { id: ID } }, error: null });
  m.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
  m.createServiceClient.mockReturnValue({ from: m.from, auth: { admin: { getUserById: m.getUserById, inviteUserByEmail: m.inviteUserByEmail } } });
  m.createAnonClient.mockReturnValue({ auth: { resetPasswordForEmail: m.resetPasswordForEmail } });
});

describe("resendAccess", () => {
  it("no-admin: rechaza ANTES de leer nada", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "No tienes permiso para esta acción." } });
    const act = await load();
    expect(await act(fd())).toEqual({ ok: false, message: "No tienes permiso para esta acción." });
    expect(m.createServiceClient).not.toHaveBeenCalled();
    expect(m.createAnonClient).not.toHaveBeenCalled();
    expect(m.from).not.toHaveBeenCalled();
  });
  it("id inválido: solicitud no válida sin tocar la base", async () => {
    const act = await load();
    expect(await act(fd("no-uuid"))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(await act(fd(null))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(m.from).not.toHaveBeenCalled();
  });
  it("cuenta sin confirmar: reenvía la invitación (misma cuenta) y no manda recuperación", async () => {
    m.getUserById.mockResolvedValue(authUser({ email_confirmed_at: null }));
    const act = await load();
    expect(await act(fd())).toEqual({ ok: true, message: "Se envió un enlace de acceso a tec@ejemplo.mx." });
    expect(m.inviteUserByEmail).toHaveBeenCalledWith("tec@ejemplo.mx", { data: { full_name: "Tec Uno" } });
    expect(m.resetPasswordForEmail).not.toHaveBeenCalled();
  });
  it("cuenta confirmada: envía recuperación con el cliente anónimo y no invita", async () => {
    const act = await load();
    expect(await act(fd())).toEqual({ ok: true, message: "Se envió un enlace de acceso a tec@ejemplo.mx." });
    expect(m.resetPasswordForEmail).toHaveBeenCalledWith("tec@ejemplo.mx");
    expect(m.inviteUserByEmail).not.toHaveBeenCalled();
  });
  it("cuenta inactiva: mensaje claro y no envía nada", async () => {
    m.maybeSingle.mockResolvedValue({ data: { id: ID, email: "tec@ejemplo.mx", full_name: "T", is_active: false }, error: null });
    const act = await load();
    const r = await act(fd());
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("inactiva") });
    expect(m.resetPasswordForEmail).not.toHaveBeenCalled();
    expect(m.inviteUserByEmail).not.toHaveBeenCalled();
  });
  it("enfriamiento por marca de Supabase (recovery_sent_at hace 1 min): no envía", async () => {
    m.getUserById.mockResolvedValue(authUser({ recovery_sent_at: new Date(NOW - 60_000).toISOString() }));
    const act = await load();
    expect(await act(fd())).toMatchObject({ ok: false, message: expect.stringContaining("espera") });
    expect(m.resetPasswordForEmail).not.toHaveBeenCalled();
  });
  it("enfriamiento en memoria: un segundo envío inmediato se rechaza", async () => {
    const act = await load();
    expect((await act(fd())).ok).toBe(true);
    const second = await act(fd());
    expect(second).toMatchObject({ ok: false, message: expect.stringContaining("espera") });
    expect(m.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });
  it("cuenta inexistente: no se encontró", async () => {
    m.maybeSingle.mockResolvedValue({ data: null, error: null });
    const act = await load();
    expect(await act(fd())).toEqual({ ok: false, message: "No se encontró la cuenta." });
  });
  it("error de Supabase: mensaje genérico sin detalles internos", async () => {
    m.resetPasswordForEmail.mockResolvedValue({ data: null, error: { status: 500, code: "unexpected_failure", message: "SMTP password invalid for smtp.x" } });
    const act = await load();
    const r = await act(fd());
    expect(r).toEqual({ ok: false, message: "No se pudo enviar el enlace. Inténtalo de nuevo más tarde." });
  });
  it("límite de tasa de Supabase: mensaje de espera", async () => {
    m.resetPasswordForEmail.mockResolvedValue({ data: null, error: { status: 429, code: "over_email_send_rate_limit", message: "x" } });
    const act = await load();
    expect(await act(fd())).toEqual({ ok: false, message: "Demasiados intentos; espera unos minutos." });
  });
  it("sin servicio configurado: mensaje de configuración", async () => {
    m.createServiceClient.mockReturnValue(null);
    const act = await load();
    expect(await act(fd())).toEqual({ ok: false, message: "El servicio no está configurado." });
  });
});

describe("setMemberRole", () => {
  type Res = { data?: unknown; error: { code?: string; message?: string } | null };
  const ORG = "22222222-2222-4222-8222-222222222222";
  const PILOT_MSG = "Para pilotos usa la pestaña Personal.";

  /** Consulta encadenable: cada método devuelve la misma consulta; `await` da `result`, `maybeSingle` da `single`. */
  function query(result: Res, single: Res = result) {
    const q: Record<string, unknown> = {};
    for (const k of ["select", "eq", "in", "update"]) q[k] = vi.fn(() => q);
    q.maybeSingle = vi.fn(async () => single);
    q.then = (ok: (v: Res) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(result).then(ok, ko);
    return q as Record<"select" | "eq" | "in" | "update" | "maybeSingle", ReturnType<typeof vi.fn>>;
  }
  let queue: ReturnType<typeof query>[];
  let orgQueue: ReturnType<typeof query>[];
  const sessionFrom = vi.fn();
  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };
  const org = (mode: string) => query({ error: null }, { data: { service_mode: mode }, error: null });
  const loadSet = async () => {
    vi.resetModules();
    return (await import("./users")).setMemberRole;
  };

  beforeEach(() => {
    queue = [];
    orgQueue = [];
    sessionFrom.mockReset();
    sessionFrom.mockImplementation((t: string) => {
      if (t === "organizations") {
        const o = orgQueue.shift();
        if (!o) throw new Error("consulta de organización sin preparar");
        return o;
      }
      if (t !== "organization_members") throw new Error(`tabla inesperada: ${t}`);
      const q = queue.shift();
      if (!q) throw new Error("consulta sin preparar");
      return q;
    });
    m.createSessionClient.mockResolvedValue({ from: sessionFrom });
  });

  it("Lector → Gerente: confirma la membresía y actualiza con ambas llaves", async () => {
    const look = query({ data: null, error: null }, { data: { role: "client_viewer" }, error: null });
    const upd = query({ data: [{ user_id: ID }], error: null });
    queue.push(look, upd);
    const act = await loadSet();
    expect(await act(form({ organization_id: ORG, user_id: ID, role: "client_manager" }))).toEqual({ ok: true });
    expect(look.eq).toHaveBeenCalledWith("organization_id", ORG);
    expect(look.eq).toHaveBeenCalledWith("user_id", ID);
    expect(upd.update).toHaveBeenCalledWith({ role: "client_manager" });
    expect(upd.eq).toHaveBeenCalledWith("organization_id", ORG);
    expect(upd.eq).toHaveBeenCalledWith("user_id", ID);
    expect(upd.in).toHaveBeenCalledWith("role", ["client_manager", "client_viewer"]);
    expect(upd.select).toHaveBeenCalledWith("user_id");
  });

  it("Gerente → Lector en cliente «App + plataforma»: consulta el cliente y actualiza", async () => {
    const o = org("full_platform");
    const upd = query({ data: [{ user_id: ID }], error: null });
    queue.push(query({ data: null, error: null }, { data: { role: "client_manager" }, error: null }), upd);
    orgQueue.push(o);
    const act = await loadSet();
    expect(await act(form({ organization_id: ORG, user_id: ID, role: "client_viewer" }))).toEqual({ ok: true });
    expect(o.eq).toHaveBeenCalledWith("id", ORG);
    expect(upd.update).toHaveBeenCalledWith({ role: "client_viewer" });
  });

  it("Gerente → Lector en cliente «Solo apps»: rechazado sin actualizar", async () => {
    queue.push(query({ data: null, error: null }, { data: { role: "client_manager" }, error: null }));
    orgQueue.push(org("app_only"));
    const act = await loadSet();
    expect(await act(form({ organization_id: ORG, user_id: ID, role: "client_viewer" }))).toEqual({
      ok: false,
      message: "Este cliente es «Solo apps»: no admite Lectores.",
    });
    expect(sessionFrom).toHaveBeenCalledTimes(2);
    expect(queue).toHaveLength(0);
  });

  it("Lector → Gerente en cliente «Solo apps»: se permite sin consultar el cliente", async () => {
    queue.push(query({ data: null, error: null }, { data: { role: "client_viewer" }, error: null }), query({ data: [{ user_id: ID }], error: null }));
    const act = await loadSet();
    expect(await act(form({ organization_id: ORG, user_id: ID, role: "client_manager" }))).toEqual({ ok: true });
    expect(sessionFrom).not.toHaveBeenCalledWith("organizations");
  });

  it.each(["full_platform", "app_only"])("mismo rol que ya tiene (cliente %s): ok sin actualizar ni consultar el cliente", async (mode) => {
    const look = query({ data: null, error: null }, { data: { role: "client_viewer" }, error: null });
    queue.push(look);
    orgQueue.push(org(mode));
    const act = await loadSet();
    expect(await act(form({ organization_id: ORG, user_id: ID, role: "client_viewer" }))).toEqual({ ok: true });
    expect(sessionFrom).toHaveBeenCalledTimes(1);
    expect(look.update).not.toHaveBeenCalled();
    expect(orgQueue).toHaveLength(1);
  });

  it("rol destino client_pilot: mensaje fijo y no toca la base", async () => {
    const act = await loadSet();
    expect(await act(form({ organization_id: ORG, user_id: ID, role: "client_pilot" }))).toEqual({ ok: false, message: PILOT_MSG });
    expect(sessionFrom).not.toHaveBeenCalled();
  });

  it("la membresía actual es client_pilot: mensaje fijo y no actualiza", async () => {
    const look = query({ data: null, error: null }, { data: { role: "client_pilot" }, error: null });
    queue.push(look);
    const act = await loadSet();
    expect(await act(form({ organization_id: ORG, user_id: ID, role: "client_viewer" }))).toEqual({ ok: false, message: PILOT_MSG });
    expect(sessionFrom).toHaveBeenCalledTimes(1);
  });

  it("membresía inexistente: no se encontró y no actualiza", async () => {
    queue.push(query({ data: null, error: null }, { data: null, error: null }));
    const act = await loadSet();
    expect(await act(form({ organization_id: ORG, user_id: ID, role: "client_viewer" }))).toEqual({ ok: false, message: "No se encontró la membresía." });
    expect(sessionFrom).toHaveBeenCalledTimes(1);
  });

  it("la actualización no afecta filas (filtrada por RLS o carrera): no reporta éxito", async () => {
    queue.push(query({ data: null, error: null }, { data: { role: "client_manager" }, error: null }), query({ data: [], error: null }));
    orgQueue.push(org("full_platform"));
    const act = await loadSet();
    expect(await act(form({ organization_id: ORG, user_id: ID, role: "client_viewer" }))).toEqual({ ok: false, message: "No se encontró la membresía." });
  });

  it("datos inválidos: solicitud no válida sin tocar la base", async () => {
    const act = await loadSet();
    expect(await act(form({ organization_id: "x", user_id: ID, role: "client_viewer" }))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(await act(form({ organization_id: ORG, user_id: ID, role: "admin" }))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(sessionFrom).not.toHaveBeenCalled();
  });

  it("no-admin: rechaza antes de abrir la sesión", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "No tienes permiso para esta acción." } });
    const act = await loadSet();
    expect(await act(form({ organization_id: ORG, user_id: ID, role: "client_manager" }))).toEqual({ ok: false, message: "No tienes permiso para esta acción." });
    expect(m.createSessionClient).not.toHaveBeenCalled();
  });
});

describe("setManagerFlies", () => {
  type Res = { data?: unknown; error: { code?: string; message?: string } | null };
  const ORG = "22222222-2222-4222-8222-222222222222";
  const NOT_MANAGER = "Solo el Gerente de este cliente puede marcarse «También vuela».";

  function query(result: Res, single: Res = result) {
    const q: Record<string, unknown> = {};
    for (const k of ["select", "eq", "update"]) q[k] = vi.fn(() => q);
    q.maybeSingle = vi.fn(async () => single);
    q.then = (ok: (v: Res) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(result).then(ok, ko);
    return q as Record<"select" | "eq" | "update" | "maybeSingle", ReturnType<typeof vi.fn>>;
  }
  let queue: ReturnType<typeof query>[];
  const sessionFrom = vi.fn();
  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };
  const lookup = (role: string | null) => query({ error: null }, { data: role ? { role } : null, error: null });
  const loadFlies = async () => {
    vi.resetModules();
    return (await import("./users")).setManagerFlies;
  };

  beforeEach(() => {
    queue = [];
    sessionFrom.mockReset();
    sessionFrom.mockImplementation((t: string) => {
      if (t !== "organization_members") throw new Error(`tabla inesperada: ${t}`);
      const q = queue.shift();
      if (!q) throw new Error("consulta sin preparar");
      return q;
    });
    m.createSessionClient.mockResolvedValue({ from: sessionFrom });
  });

  it("marca al Gerente: actualiza flies solo en su fila de Gerente y revalida", async () => {
    const look = lookup("client_manager");
    const upd = query({ data: [{ user_id: ID }], error: null });
    queue.push(look, upd);
    const act = await loadFlies();
    expect(await act(form({ organization_id: ORG, user_id: ID, flies: "true" }))).toEqual({ ok: true });
    expect(look.eq).toHaveBeenCalledWith("organization_id", ORG);
    expect(look.eq).toHaveBeenCalledWith("user_id", ID);
    expect(upd.update).toHaveBeenCalledWith({ flies: true });
    expect(upd.eq).toHaveBeenCalledWith("organization_id", ORG);
    expect(upd.eq).toHaveBeenCalledWith("user_id", ID);
    expect(upd.eq).toHaveBeenCalledWith("role", "client_manager");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/clientes", "layout");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/proyectos", "layout");
  });

  it("casilla sin marcar (campo ausente): flies = false", async () => {
    const upd = query({ data: [{ user_id: ID }], error: null });
    queue.push(lookup("client_manager"), upd);
    const act = await loadFlies();
    expect(await act(form({ organization_id: ORG, user_id: ID }))).toEqual({ ok: true });
    expect(upd.update).toHaveBeenCalledWith({ flies: false });
  });

  it.each([["client_viewer"], ["client_pilot"]])("la fila es %s: mensaje claro y no actualiza", async (role) => {
    queue.push(lookup(role));
    const act = await loadFlies();
    expect(await act(form({ organization_id: ORG, user_id: ID, flies: "true" }))).toEqual({ ok: false, message: NOT_MANAGER });
    expect(sessionFrom).toHaveBeenCalledTimes(1);
  });

  it("sin membresía en ese cliente: mensaje claro y no actualiza", async () => {
    queue.push(lookup(null));
    const act = await loadFlies();
    expect(await act(form({ organization_id: ORG, user_id: ID, flies: "true" }))).toEqual({ ok: false, message: NOT_MANAGER });
    expect(sessionFrom).toHaveBeenCalledTimes(1);
  });

  it("la actualización no afecta filas (cambió de rol en medio): no reporta éxito", async () => {
    queue.push(lookup("client_manager"), query({ data: [], error: null }));
    const act = await loadFlies();
    expect(await act(form({ organization_id: ORG, user_id: ID, flies: "true" }))).toEqual({ ok: false, message: NOT_MANAGER });
  });

  it("error de la base al buscar o al guardar: mensaje genérico", async () => {
    queue.push(query({ error: null }, { data: null, error: { code: "42501" } }));
    const act = await loadFlies();
    expect(await act(form({ organization_id: ORG, user_id: ID, flies: "true" }))).toEqual({ ok: false, message: "No se pudo guardar «También vuela»." });
    queue.push(lookup("client_manager"), query({ data: null, error: { code: "42501" } }));
    expect(await act(form({ organization_id: ORG, user_id: ID, flies: "true" }))).toEqual({ ok: false, message: "No se pudo guardar «También vuela»." });
  });

  it("datos inválidos: solicitud no válida sin tocar la base", async () => {
    const act = await loadFlies();
    expect(await act(form({ organization_id: "x", user_id: ID, flies: "true" }))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(await act(form({ organization_id: ORG, user_id: ID, flies: "quizá" }))).toEqual({ ok: false, message: "Solicitud no válida." });
    expect(sessionFrom).not.toHaveBeenCalled();
  });

  it("no-admin: rechaza antes de abrir la sesión", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "No tienes permiso para esta acción." } });
    const act = await loadFlies();
    expect(await act(form({ organization_id: ORG, user_id: ID, flies: "true" }))).toEqual({ ok: false, message: "No tienes permiso para esta acción." });
    expect(m.createSessionClient).not.toHaveBeenCalled();
  });
});

describe("invitePortalUser", () => {
  const ORG = "22222222-2222-4222-8222-222222222222";
  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };
  const base = { kind: "client", organization_id: ORG, email: "ger@cliente.mx", full_name: "Gerente Uno" };
  const load = async () => {
    vi.resetModules();
    const invite = await import("@/lib/inspections/invite");
    const mocked = vi.mocked(invite.inviteWithAccess);
    mocked.mockResolvedValue({ ok: true } as never);
    return { invitePortalUser: (await import("./users")).invitePortalUser, inviteWithAccess: mocked };
  };
  const ROLE_MESSAGE = "Elige un rol del portal: Gerente o Lector.";
  const P1 = "44444444-4444-4444-8444-444444444444";
  const P2 = "55555555-5555-4555-8555-555555555555";
  const NEW_USER = "66666666-6666-4666-8666-666666666666";

  beforeEach(() => {
    m.createSessionClient.mockResolvedValue({});
  });

  it("client_manager: invita con ese rol", async () => {
    const { invitePortalUser, inviteWithAccess } = await load();
    expect(await invitePortalUser(form({ ...base, member_role: "client_manager" }))).toEqual({ ok: true });
    expect(inviteWithAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ member_role: "client_manager" }),
      expect.anything(),
    );
  });

  it("Gerente: ignora project_ids (no consulta proyectos ni registra asignaciones)", async () => {
    const sessionFrom = vi.fn(() => {
      throw new Error("no debe consultar la base");
    });
    m.createSessionClient.mockResolvedValue({ from: sessionFrom });
    const { invitePortalUser, inviteWithAccess } = await load();
    const f = form({ ...base, member_role: "client_manager" });
    f.append("project_ids", P1);
    f.append("project_ids", "no-uuid");
    expect(await invitePortalUser(f)).toEqual({ ok: true });
    expect(inviteWithAccess).toHaveBeenCalled();
    expect(sessionFrom).not.toHaveBeenCalled();
  });

  describe("Lector", () => {
    type Res = { data?: unknown; error: { code?: string; message?: string } | null };
    function query(result: Res, single: Res = result) {
      const q: Record<string, unknown> = {};
      for (const k of ["select", "eq", "in", "insert", "upsert"]) q[k] = vi.fn(() => q);
      q.maybeSingle = vi.fn(async () => single);
      q.then = (ok: (v: Res) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(result).then(ok, ko);
      return q as Record<"select" | "eq" | "in" | "insert" | "upsert" | "maybeSingle", ReturnType<typeof vi.fn>>;
    }
    let queue: { table: string; q: ReturnType<typeof query> }[];
    const sessionFrom = vi.fn();
    const viewerForm = (ids: string[]) => {
      const f = form({ ...base, member_role: "client_viewer" });
      for (const pid of ids) f.append("project_ids", pid);
      return f;
    };
    const org = (mode: string) => ({ table: "organizations", q: query({ error: null }, { data: { service_mode: mode }, error: null }) });
    const projects = (ids: string[]) => ({ table: "projects", q: query({ data: ids.map((id) => ({ id })), error: null }) });

    beforeEach(() => {
      queue = [];
      sessionFrom.mockReset();
      sessionFrom.mockImplementation((t: string) => {
        const next = queue.shift();
        if (!next) throw new Error(`consulta sin preparar: ${t}`);
        if (next.table !== t) throw new Error(`tabla inesperada: ${t} (se esperaba ${next.table})`);
        return next.q;
      });
      m.createSessionClient.mockResolvedValue({ from: sessionFrom });
    });

    it.each([[[]], [["no-uuid"]], [[P1, "no-uuid"]]])("project_ids %j: pide elegir un proyecto sin invitar", async (ids) => {
      const { invitePortalUser, inviteWithAccess } = await load();
      expect(await invitePortalUser(viewerForm(ids))).toEqual({ ok: false, message: "Elige al menos un proyecto para el Lector." });
      expect(inviteWithAccess).not.toHaveBeenCalled();
      expect(sessionFrom).not.toHaveBeenCalled();
    });

    it("cliente «solo apps»: rechazado sin invitar", async () => {
      queue.push(org("app_only"));
      const { invitePortalUser, inviteWithAccess } = await load();
      expect(await invitePortalUser(viewerForm([P1]))).toEqual({ ok: false, message: "Este cliente es «Solo apps»: no admite Lectores." });
      expect(inviteWithAccess).not.toHaveBeenCalled();
    });

    it("un proyecto de otro cliente: solicitud no válida sin invitar", async () => {
      const p = projects([P1]);
      queue.push(org("full_platform"), p);
      const { invitePortalUser, inviteWithAccess } = await load();
      expect(await invitePortalUser(viewerForm([P1, P2]))).toEqual({ ok: false, message: "Solicitud no válida." });
      expect(p.q.in).toHaveBeenCalledWith("id", [P1, P2]);
      expect(p.q.eq).toHaveBeenCalledWith("organization_id", ORG);
      expect(inviteWithAccess).not.toHaveBeenCalled();
    });

    it("camino feliz: invita y registra una asignación por proyecto", async () => {
      const ins = query({ error: null });
      queue.push(org("full_platform"), projects([P1, P2]), { table: "project_assignments", q: ins });
      const { invitePortalUser, inviteWithAccess } = await load();
      inviteWithAccess.mockResolvedValue({ ok: true, userId: NEW_USER } as never);
      expect(await invitePortalUser(viewerForm([P1, P2]))).toEqual({ ok: true });
      expect(inviteWithAccess).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ member_role: "client_viewer" }),
        expect.anything(),
      );
      expect(ins.upsert).toHaveBeenCalledWith(
        [
          { project_id: P1, user_id: NEW_USER },
          { project_id: P2, user_id: NEW_USER },
        ],
        { onConflict: "project_id,user_id", ignoreDuplicates: true },
      );
    });

    it("Lector que ya ve uno de los proyectos: sin aviso de asignación fallida", async () => {
      const ins = query({ error: null });
      queue.push(org("full_platform"), projects([P1, P2]), { table: "project_assignments", q: ins });
      const { invitePortalUser, inviteWithAccess } = await load();
      inviteWithAccess.mockResolvedValue({ ok: true, userId: NEW_USER, reused: true } as never);
      expect(await invitePortalUser(viewerForm([P1, P2]))).toEqual({ ok: true });
      expect(ins.insert).not.toHaveBeenCalled();
      expect(ins.upsert).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ ignoreDuplicates: true }));
    });

    it("la invitación conserva su mensaje (cuenta reutilizada) si los proyectos se registran", async () => {
      queue.push(org("full_platform"), projects([P1]), { table: "project_assignments", q: query({ error: null }) });
      const { invitePortalUser, inviteWithAccess } = await load();
      inviteWithAccess.mockResolvedValue({ ok: true, userId: NEW_USER, reused: true, message: "Cuenta reutilizada." } as never);
      expect(await invitePortalUser(viewerForm([P1]))).toEqual({ ok: true, message: "Cuenta reutilizada." });
    });

    it("falla el registro de proyectos: éxito con aviso", async () => {
      queue.push(org("full_platform"), projects([P1]), { table: "project_assignments", q: query({ error: { code: "P0001", message: "x" } }) });
      const { invitePortalUser, inviteWithAccess } = await load();
      inviteWithAccess.mockResolvedValue({ ok: true, userId: NEW_USER } as never);
      expect(await invitePortalUser(viewerForm([P1]))).toEqual({
        ok: true,
        message: "Invitación enviada, pero no se pudieron registrar sus proyectos. Agrégalos en Accesos.",
      });
    });

    it("falla el registro de proyectos con mensaje de la invitación: une ambos mensajes", async () => {
      queue.push(org("full_platform"), projects([P1]), { table: "project_assignments", q: query({ error: { code: "P0001", message: "x" } }) });
      const { invitePortalUser, inviteWithAccess } = await load();
      inviteWithAccess.mockResolvedValue({ ok: true, userId: NEW_USER, reused: true, message: "Cuenta reutilizada." } as never);
      expect(await invitePortalUser(viewerForm([P1]))).toEqual({
        ok: true,
        message: "Cuenta reutilizada. Invitación enviada, pero no se pudieron registrar sus proyectos. Agrégalos en Accesos.",
      });
    });

    it("la invitación falla: no registra proyectos", async () => {
      queue.push(org("full_platform"), projects([P1]));
      const { invitePortalUser, inviteWithAccess } = await load();
      inviteWithAccess.mockResolvedValue({ ok: false, message: "Ya existe una cuenta con ese correo." } as never);
      expect(await invitePortalUser(viewerForm([P1]))).toEqual({ ok: false, message: "Ya existe una cuenta con ese correo." });
      expect(sessionFrom).toHaveBeenCalledTimes(2);
    });
  });

  it.each([["client_pilot"], [""], ["admin"]])("member_role %j fabricado: rechazado sin invitar", async (role) => {
    const { invitePortalUser, inviteWithAccess } = await load();
    expect(await invitePortalUser(form({ ...base, member_role: role }))).toEqual({ ok: false, message: ROLE_MESSAGE });
    expect(inviteWithAccess).not.toHaveBeenCalled();
  });

  it("kind staff fabricado: rechazado sin invitar", async () => {
    const { invitePortalUser, inviteWithAccess } = await load();
    expect(await invitePortalUser(form({ ...base, kind: "staff", platform_role: "admin", member_role: "client_viewer" }))).toEqual({
      ok: false,
      message: ROLE_MESSAGE,
    });
    expect(inviteWithAccess).not.toHaveBeenCalled();
  });

  it("no-admin: rechaza antes de validar o invitar", async () => {
    m.requireAdminAction.mockResolvedValue({ error: { ok: false, message: "No tienes permiso para esta acción." } });
    const { invitePortalUser, inviteWithAccess } = await load();
    expect(await invitePortalUser(form({ ...base, member_role: "client_pilot" }))).toEqual({
      ok: false,
      message: "No tienes permiso para esta acción.",
    });
    expect(inviteWithAccess).not.toHaveBeenCalled();
  });
});
