import { describe, expect, test } from "vitest";
import {
  crewDefaults,
  decideOrganization,
  decideProjectDefaults,
  decideProject,
  isUniqueViolation,
  machineCountText,
  normalizeName,
  planPilot,
  planTechnician,
  existingAccountNote,
  reusedTurbinesWarning,
} from "./field-project-rules";

describe("normalizeName", () => {
  test("ignora mayúsculas, acentos y espacios repetidos", () => {
    expect(normalizeName("  Parque  EÓLICO Ñandú ")).toBe("parque eolico nandu");
  });
});

describe("decideOrganization", () => {
  test("mismo nombre (sin distinguir acentos ni mayúsculas): reutiliza", () => {
    expect(decideOrganization("Energía Norte", "energia  norte")).toEqual({ action: "continue" });
  });
  test("otro nombre: se detiene y nombra a la dueña del identificador", () => {
    const d = decideOrganization("Cliente A", "Cliente Z");
    expect(d.action).toBe("stop");
    expect(d.action === "stop" && d.message).toContain("“Cliente A”");
  });
});

describe("decideProject", () => {
  test.each(["delivered", "archived"])("estado %s: se detiene antes de ligar y asignar", (status) => {
    const d = decideProject({ name: "Campaña", status }, "in_field");
    expect(d.action).toBe("stop");
    expect(d.action === "stop" && d.message).toMatch(/Campaña.*estado.*reábrelo o usa otro código/);
  });
  test("estado distinto del pedido: continúa con advertencia", () => {
    const d = decideProject({ name: "Campaña", status: "planned" }, "in_field");
    expect(d.action).toBe("continue");
    expect(d.action === "continue" && d.warning).toContain("Planeado");
  });
  test("mismo estado: continúa sin advertencia", () => {
    expect(decideProject({ name: "Campaña", status: "in_field" }, "in_field")).toEqual({ action: "continue" });
  });
});

describe("planTechnician", () => {
  const tech = { platform_role: "technician", is_active: true };
  test("sin cuenta: invita", () => expect(planTechnician(null, false, null)).toEqual({ kind: "invite" }));
  test("administrador: se detiene", () => {
    expect(planTechnician({ platform_role: "admin", is_active: true }, false, true).kind).toBe("stop");
  });
  test("sin rol y miembro de cliente: se detiene; sin membresía: promueve", () => {
    expect(planTechnician({ platform_role: null, is_active: true }, true, null).kind).toBe("stop");
    expect(planTechnician({ platform_role: null, is_active: true }, false, null)).toEqual({ kind: "promote" });
  });
  test("técnico inactivo: activa", () => {
    expect(planTechnician({ ...tech, is_active: false }, false, true)).toEqual({ kind: "activate" });
  });
  test("invitación sin aceptar: reenvía; aceptada o desconocida: reutiliza", () => {
    expect(planTechnician(tech, false, false)).toEqual({ kind: "resend" });
    expect(planTechnician(tech, false, true)).toEqual({ kind: "reuse" });
    expect(planTechnician(tech, false, null)).toEqual({ kind: "reuse" });
  });
  test("servicio activo y aceptado: reutiliza", () => {
    expect(planTechnician({ platform_role: "service", is_active: true }, false, true)).toEqual({ kind: "reuse" });
  });
});

describe("reusedTurbinesWarning", () => {
  const existing = new Map([["A", { code: "X1", lat: 1, lon: 2 }]]);
  test("sin reutilizadas: sin aviso", () => {
    expect(reusedTurbinesWarning([{ name: "B" }], existing)).toBeUndefined();
  });
  test("reutilizada idéntica: aviso simple", () => {
    const w = reusedTurbinesWarning([{ name: "A", code: "X1" }], existing);
    expect(w).toContain("no se modificaron sus datos");
    expect(w).not.toContain("distintos");
  });
  test("reutilizada con código o coordenadas distintos: lo menciona", () => {
    const w = reusedTurbinesWarning([{ name: "A", code: "Z9" }], existing);
    expect(w).toContain("distintos (A)");
  });
});

test("isUniqueViolation", () => {
  expect(isUniqueViolation({ code: "23505" })).toBe(true);
  expect(isUniqueViolation({ code: "42501" })).toBe(false);
  expect(isUniqueViolation(null)).toBe(false);
});

test("machineCountText", () => {
  expect(machineCountText(20)).toBe("El proyecto incluye las 20 máquinas del parque.");
  expect(machineCountText(1)).toBe("El proyecto incluye la máquina del parque.");
});

describe("planPilot", () => {
  const ORG = "org-cliente";
  const none = { platformRole: null, membership: null };
  const member = (role: string, organizationId = ORG) => ({ platformRole: null, membership: { organizationId, role } });
  test("correo nuevo (o cuenta sin acceso): invita como piloto del cliente", () => {
    expect(planPilot(none, ORG, false)).toEqual({ kind: "invite_client_pilot" });
  });
  test("ya es piloto del mismo cliente: se reutiliza", () => {
    expect(planPilot(member("client_pilot"), ORG, false)).toEqual({ kind: "reuse_client_pilot" });
  });
  test("es Gerente del mismo cliente: también vuela", () => {
    expect(planPilot(member("client_manager"), ORG, false)).toEqual({ kind: "manager_flies" });
  });
  test("es Lector del mismo cliente: falla con el mensaje de Accesos", () => {
    expect(planPilot(member("client_viewer"), ORG, false)).toEqual({
      kind: "fail",
      message: "Esta persona es Lector de este cliente; cámbiala a piloto en Accesos.",
    });
  });
  test.each(["client_pilot", "client_manager", "client_viewer"])("es miembro (%s) de otro cliente: falla", (role) => {
    const r = planPilot(member(role, "otro"), ORG, false);
    expect(r.kind).toBe("fail");
    expect(r.kind === "fail" && r.message).toContain("otro cliente");
  });
  test.each(["admin", "technician", "service"])("tiene rol de plataforma (%s): falla", (platformRole) => {
    const r = planPilot({ platformRole, membership: null }, ORG, false);
    expect(r.kind).toBe("fail");
    expect(r.kind === "fail" && r.message).toContain("personal de NEXUS");
  });
  test("organización catálogo: técnico de NEXUS, igual que antes", () => {
    expect(planPilot(none, ORG, true)).toEqual({ kind: "technician" });
    expect(planPilot({ platformRole: "technician", membership: null }, ORG, true)).toEqual({ kind: "technician" });
  });
});

describe("existingAccountNote", () => {
  const note = "La cuenta ya existía: si necesita crear o recuperar su contraseña, usa «Reenviar acceso» en Usuarios o en el proyecto.";
  test.each(["reuse", "activate", "promote"] as const)("cuenta existente (%s): avisa de «Reenviar acceso»", (k) => {
    expect(existingAccountNote(k)).toBe(note);
  });
  test.each(["invite", "resend", "stop"] as const)("%s: sin nota (ya se envió invitación o no aplica)", (k) => {
    expect(existingAccountNote(k)).toBeNull();
  });
});

describe("crewDefaults", () => {
  test("el técnico principal cuenta como piloto; el resto se une con «, » por función y en orden", () => {
    expect(
      crewDefaults({ name: "Ana Pérez", role: "pilot" }, [
        { full_name: "Luis Gómez", role: "pilot" },
        { full_name: "Marta Ruiz", role: "assistant" },
        { full_name: "Iván Soto", role: "assistant" },
      ]),
    ).toEqual({ pilot: "Ana Pérez, Luis Gómez", assistant: "Marta Ruiz, Iván Soto" });
  });
  test("sin asistentes: solo piloto", () => {
    expect(crewDefaults({ name: "Ana", role: "pilot" }, [])).toEqual({ pilot: "Ana" });
  });
  test("el técnico principal puede ser asistente", () => {
    expect(crewDefaults({ name: "Ana", role: "assistant" }, [{ full_name: "Luis", role: "pilot" }])).toEqual({ pilot: "Luis", assistant: "Ana" });
  });
  test("no repite un nombre (sin distinguir acentos ni mayúsculas)", () => {
    expect(crewDefaults({ name: "Ana Pérez", role: "pilot" }, [{ full_name: "ana  perez", role: "pilot" }])).toEqual({ pilot: "Ana Pérez" });
  });
});

describe("decideProjectDefaults", () => {
  const ex = (p: string | null, a: string | null, d: string | null) => ({ default_pilot_name: p, default_assistant_name: a, default_drone_model: d });
  test("sin datos pedidos: sin aviso", () => {
    expect(decideProjectDefaults("P", ex("X", null, null), {})).toBeUndefined();
  });
  test("iguales (reintento del mismo formulario): sin aviso", () => {
    expect(decideProjectDefaults("P", ex("Ana", "Luis", "M300"), { pilot: "ana", assistant: "Luis", drone: "M300" })).toBeUndefined();
  });
  test("distintos: avisa qué campos y que no se modificaron", () => {
    const w = decideProjectDefaults("Campaña", ex("Otro", null, "M300"), { pilot: "Ana", assistant: "Luis", drone: "M300" });
    expect(w).toContain("«Campaña»");
    expect(w).toContain("piloto");
    expect(w).toContain("asistente");
    expect(w).not.toContain("dron");
    expect(w).toContain("No se modificaron");
  });
});
