/** Reglas de decisión de «Nuevo proyecto de campo» (puras, sin base de datos): reutilizar, detener o advertir. */

import { PROJECT_STATUS_LABEL } from "@/lib/inspections/labels";

/** Compara nombres sin distinguir mayúsculas, acentos ni espacios repetidos. */
export function normalizeName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export type Decision = { action: "continue"; warning?: string } | { action: "stop"; message: string };

/** Un identificador (slug) existente solo se reutiliza si pertenece a la organización con ese nombre. */
export function decideOrganization(foundName: string, submittedName: string): Decision {
  if (normalizeName(foundName) === normalizeName(submittedName)) return { action: "continue" };
  return {
    action: "stop",
    message: `El identificador ya pertenece a “${foundName}”. Usa otro identificador o elige ese cliente de la lista.`,
  };
}

const statusLabel = (s: string) => PROJECT_STATUS_LABEL[s as keyof typeof PROJECT_STATUS_LABEL] ?? s;

/** Proyecto existente (mismo código o nombre): se detiene si está cerrado; avisa si su estado difiere del pedido. */
export function decideProject(existing: { name: string; status: string }, requestedStatus: string): Decision {
  if (existing.status === "delivered" || existing.status === "archived") {
    return {
      action: "stop",
      message: `El proyecto «${existing.name}» está en estado «${statusLabel(existing.status)}»; reábrelo o usa otro código.`,
    };
  }
  if (existing.status !== requestedStatus) {
    return {
      action: "continue",
      warning: `El proyecto «${existing.name}» ya existía en estado «${statusLabel(existing.status)}» (se pidió «${statusLabel(requestedStatus)}»); no se modificó.`,
    };
  }
  return { action: "continue" };
}

export type TechnicianPlan =
  | { kind: "stop"; message: string }
  | { kind: "invite" }
  | { kind: "promote" }
  | { kind: "activate" }
  | { kind: "resend" }
  | { kind: "reuse" };

/**
 * Qué hacer con el correo del técnico. `confirmed`: la cuenta ya aceptó la invitación
 * (true/false) o se desconoce (null; no se reenvía nada).
 */
export function planTechnician(
  profile: { platform_role: string | null; is_active: boolean } | null,
  isClientMember: boolean,
  confirmed: boolean | null,
): TechnicianPlan {
  if (!profile) return { kind: "invite" };
  if (profile.platform_role === "admin") {
    return { kind: "stop", message: "Ese correo es de un administrador; elige a un técnico o integrante de servicio." };
  }
  if (!profile.platform_role) {
    if (isClientMember) return { kind: "stop", message: "Ese correo es de una cuenta de cliente; usa otro correo para el técnico." };
    return { kind: "promote" };
  }
  if (!profile.is_active) return { kind: "activate" };
  return confirmed === false ? { kind: "resend" } : { kind: "reuse" };
}

/** «El proyecto incluye las N máquinas del parque.» */
export const machineCountText = (n: number) =>
  n === 1 ? "El proyecto incluye la máquina del parque." : `El proyecto incluye las ${n} máquinas del parque.`;

export type PilotPlan =
  | { kind: "invite_client_pilot" }
  | { kind: "reuse_client_pilot" }
  | { kind: "manager_flies" }
  | { kind: "technician" }
  | { kind: "fail"; message: string };

export const VIEWER_PILOT_MESSAGE = "Esta persona es Lector de este cliente; cámbiala a piloto en Accesos.";

/**
 * Qué hacer con el correo de un piloto (o personal adicional) del proyecto. El piloto es del equipo del cliente:
 * `client_pilot` de su organización o su Gerente marcado como que vuela; nunca personal de NEXUS ni de otro cliente
 * (una persona, un solo lado). Si el cliente es la organización catálogo (proyecto del propio NEXUS) se conserva el
 * alta como técnico de NEXUS. `membership`: la del cliente si la tiene; si no, cualquier otra suya (o null).
 */
export function planPilot(
  existing: { platformRole: string | null; membership: { organizationId: string; role: string } | null },
  orgId: string,
  isCatalogOrg: boolean,
): PilotPlan {
  if (isCatalogOrg) return { kind: "technician" };
  if (existing.platformRole) {
    return { kind: "fail", message: "Ese correo es de personal de NEXUS; el piloto debe ser del equipo del cliente. Usa otro correo." };
  }
  const m = existing.membership;
  if (!m) return { kind: "invite_client_pilot" };
  if (m.organizationId !== orgId) {
    return { kind: "fail", message: "Ese correo ya pertenece a otro cliente; una persona solo puede estar en un cliente. Usa otro correo." };
  }
  if (m.role === "client_pilot") return { kind: "reuse_client_pilot" };
  if (m.role === "client_manager") return { kind: "manager_flies" };
  if (m.role === "client_viewer") return { kind: "fail", message: VIEWER_PILOT_MESSAGE };
  return { kind: "fail", message: "Ese correo tiene un rol en el cliente que no puede volar." };
}

/** Nota para cuentas que ya existían (no se les envió correo): cómo darles acceso a su contraseña. */
export function existingAccountNote(kind: TechnicianPlan["kind"]): string | null {
  return kind === "reuse" || kind === "activate" || kind === "promote"
    ? "La cuenta ya existía: si necesita crear o recuperar su contraseña, usa «Reenviar acceso» en Usuarios o en el proyecto."
    : null;
}

/** Aviso cuando hay turbinas que ya existían en el sitio (no se modifican sus datos). */
export function reusedTurbinesWarning(
  requested: { name: string; code?: string; lat?: number; lon?: number }[],
  existing: Map<string, { code: string | null; lat: number | null; lon: number | null }>,
): string | undefined {
  const reused = requested.filter((t) => existing.has(t.name));
  if (reused.length === 0) return undefined;
  const differ = reused.filter((t) => {
    const e = existing.get(t.name)!;
    return (t.code !== undefined && t.code !== e.code) || (t.lat !== undefined && t.lat !== e.lat) || (t.lon !== undefined && t.lon !== e.lon);
  });
  const base = `${reused.length} ${reused.length === 1 ? "turbina ya existía y se reutilizó" : "turbinas ya existían y se reutilizaron"}; no se modificaron sus datos.`;
  return differ.length > 0
    ? `${base} ${differ.length} traían código o coordenadas distintos (${differ.slice(0, 3).map((t) => t.name).join(", ")}${differ.length > 3 ? "…" : ""}): edítalas en el parque si hace falta.`
    : base;
}

/** Violación de unicidad de Postgres: otro envío simultáneo creó lo mismo. */
export const isUniqueViolation = (error: { code?: string } | null | undefined) => error?.code === "23505";

export const CONCURRENT_MESSAGE = "Otro envío creó lo mismo al mismo tiempo; vuelve a enviar el formulario.";

export type CrewRole = "pilot" | "assistant";

/** Máximo de caracteres de los nombres unidos de una función (igual que el CHECK de la base). */
export const MAX_CREW_NAMES_LENGTH = 500;

/**
 * Datos de campo por defecto del proyecto a partir del personal: el técnico principal (piloto por defecto)
 * y el personal adicional; los nombres de una misma función se unen con «, » (sin repetir), en orden.
 */
export function crewDefaults(
  technician: { name: string; role: CrewRole },
  staff: { full_name: string; role: CrewRole }[],
): { pilot?: string; assistant?: string } {
  const lists: Record<CrewRole, string[]> = { pilot: [], assistant: [] };
  const seen: Record<CrewRole, Set<string>> = { pilot: new Set(), assistant: new Set() };
  for (const p of [{ name: technician.name, role: technician.role }, ...staff.map((s) => ({ name: s.full_name, role: s.role }))]) {
    const name = p.name.trim();
    const key = normalizeName(name);
    if (!name || seen[p.role].has(key)) continue;
    seen[p.role].add(key);
    lists[p.role].push(name);
  }
  return {
    ...(lists.pilot.length > 0 ? { pilot: lists.pilot.join(", ") } : {}),
    ...(lists.assistant.length > 0 ? { assistant: lists.assistant.join(", ") } : {}),
  };
}

/**
 * Proyecto ya existente: sus datos de campo por defecto NO se pisan. Devuelve un aviso si lo pedido difiere de lo
 * guardado (ningún aviso si no se pidió nada o es lo mismo, p. ej. al reenviar el formulario).
 */
export function decideProjectDefaults(
  projectName: string,
  existing: { default_pilot_name: string | null; default_assistant_name: string | null; default_drone_model: string | null },
  requested: { pilot?: string; assistant?: string; drone?: string },
): string | undefined {
  const differs = (have: string | null, want: string | undefined) =>
    want !== undefined && normalizeName(have ?? "") !== normalizeName(want);
  const fields = [
    differs(existing.default_pilot_name, requested.pilot) && "piloto",
    differs(existing.default_assistant_name, requested.assistant) && "asistente",
    differs(existing.default_drone_model, requested.drone) && "dron",
  ].filter(Boolean) as string[];
  if (fields.length === 0) return undefined;
  return `El proyecto «${projectName}» ya tenía otros datos de campo (${fields.join(", ")}), quizá de un intento anterior que falló a medias. No se modificaron: las inspecciones nuevas usarán los datos guardados. Si no son los correctos, corrígelos en «Editar proyecto y contactos».`;
}
