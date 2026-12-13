"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { InviteUserSchema, PORTAL_MEMBER_ROLES as PORTAL_ROLES } from "@/contracts/inspections-admin";
import { adminRoutes } from "@/lib/admin/routes";
import { COOLDOWN_MESSAGE, decideResend, lastSentAt, RESET_RATE_MESSAGE, type ResendResult } from "@/lib/auth/access-rules";
import { resendByUser } from "@/lib/auth/reset-limits";
import { dbErrorMessage, fail, requireAdminAction, type ActionResult } from "@/lib/inspections/admin-action";
import { deleteUserAccount } from "@/lib/inspections/delete-user";
import { inviteWithAccess } from "@/lib/inspections/invite";
import { createAnonClient, createServiceClient, createSessionClient } from "@/services/supabase/server";

const str = (fd: FormData, k: string) => {
  const v = String(fd.get(k) ?? "").trim();
  return v === "" ? undefined : v;
};

function revalidateUsers() {
  revalidatePath(adminRoutes.team);
  revalidatePath(adminRoutes.clients, "layout");
}

type ActionWithMessage = { ok: true; message?: string } | { ok: false; message: string };

export async function inviteUser(fd: FormData): Promise<ActionWithMessage> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  return withoutUserId(await invite(fd));
}

const VIEWER_PROJECTS_MESSAGE = "Elige al menos un proyecto para el Lector.";
const APP_ONLY_VIEWER_MESSAGE = "Este cliente es «Solo apps»: no admite Lectores.";
const VIEWER_ASSIGN_WARNING = "Invitación enviada, pero no se pudieron registrar sus proyectos. Agrégalos en Accesos.";

/**
 * Invitación de la pestaña Accesos: solo cuentas de cliente con rol de portal (Gerente o Lector).
 * Se valida aquí, no en el formulario: un POST fabricado no puede dar otro rol (p. ej. piloto o personal).
 * El Lector se invita con uno o más proyectos del cliente (`project_ids`), solo si el cliente es «App + plataforma»;
 * tras invitarlo se registra en esos proyectos. Al Gerente se le ignoran los `project_ids`.
 */
export async function invitePortalUser(fd: FormData): Promise<ActionWithMessage> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const role = z.enum(PORTAL_ROLES).safeParse(str(fd, "member_role"));
  if (str(fd, "kind") !== "client" || !role.success) return fail("Elige un rol del portal: Gerente o Lector.");
  if (role.data !== "client_viewer") return withoutUserId(await invite(fd));

  const ids = z.array(z.uuid()).min(1).safeParse(fd.getAll("project_ids").map((v) => String(v).trim()));
  if (!ids.success) return fail(VIEWER_PROJECTS_MESSAGE);
  const projectIds = [...new Set(ids.data)];
  const orgId = z.uuid().safeParse(str(fd, "organization_id"));
  if (!orgId.success) return fail("Solicitud no válida.");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");

  const { data: org, error: orgError } = await sb.from("organizations").select("service_mode").eq("id", orgId.data).maybeSingle();
  if (orgError) return fail(dbErrorMessage(orgError, "No se pudo enviar la invitación."));
  if (!org) return fail("Solicitud no válida.");
  if (org.service_mode !== "full_platform") return fail(APP_ONLY_VIEWER_MESSAGE);
  const { data: owned, error: projectsError } = await sb
    .from("projects")
    .select("id")
    .in("id", projectIds)
    .eq("organization_id", orgId.data);
  if (projectsError) return fail(dbErrorMessage(projectsError, "No se pudo enviar la invitación."));
  if ((owned ?? []).length !== projectIds.length) return fail("Solicitud no válida.");

  const invited = await invite(fd);
  if (!invited.ok) return invited;
  const { userId, ...result } = invited;
  const { error } = await sb
    .from("project_assignments")
    .upsert(projectIds.map((project_id) => ({ project_id, user_id: userId })), { onConflict: "project_id,user_id", ignoreDuplicates: true });
  if (error) return { ok: true, message: result.message ? `${result.message} ${VIEWER_ASSIGN_WARNING}` : VIEWER_ASSIGN_WARNING };
  revalidatePath(adminRoutes.projects, "layout");
  return result;
}

type InviteOutcome = { ok: true; message?: string; userId: string } | { ok: false; message: string };

function withoutUserId(r: InviteOutcome): ActionWithMessage {
  if (!r.ok) return r;
  return r.message ? { ok: true, message: r.message } : { ok: true };
}

/** Cuerpo común de las invitaciones (quien llama ya comprobó que es admin). Devuelve el id del invitado. */
async function invite(fd: FormData): Promise<InviteOutcome> {
  const parsed = InviteUserSchema.safeParse({
    email: str(fd, "email")?.toLowerCase(),
    full_name: str(fd, "full_name"),
    kind: str(fd, "kind"),
    platform_role: str(fd, "platform_role"),
    organization_id: str(fd, "organization_id"),
    member_role: str(fd, "member_role"),
  });
  if (!parsed.success) {
    const custom = parsed.error.issues.find((i) => i.code === "custom");
    return { ok: false, message: custom?.message ?? "Revisa el correo, el nombre y los datos de acceso." };
  }
  const input = parsed.data;

  const service = createServiceClient();
  const sb = await createSessionClient();
  if (!service || !sb) return { ok: false, message: "El servicio no está configurado." };

  const invited = await inviteWithAccess(service, sb, input, createAnonClient());
  if (!invited.ok) return { ok: false, message: invited.message };
  revalidateUsers();
  return invited.message ? { ok: true, message: invited.message, userId: invited.userId } : { ok: true, userId: invited.userId };
}

export async function setUserActive(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const id = z.uuid().safeParse(str(fd, "user_id"));
  const active = str(fd, "active");
  if (!id.success || (active !== "true" && active !== "false")) return fail("Solicitud no válida.");
  if (id.data === gate.viewer.user.id && active === "false") return fail("No puedes desactivar tu propia cuenta.");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const { data, error } = await sb.from("profiles").update({ is_active: active === "true" }).eq("id", id.data).select("id");
  if (error) return fail(dbErrorMessage(error, "No se pudo actualizar la cuenta."));
  if (!data?.length) return fail("No se encontró la cuenta.");
  revalidateUsers();
  return { ok: true };
}

export async function removeMembership(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const orgId = z.uuid().safeParse(str(fd, "organization_id"));
  const userId = z.uuid().safeParse(str(fd, "user_id"));
  if (!orgId.success || !userId.success) return fail("Solicitud no válida.");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const { data, error } = await sb
    .from("organization_members")
    .delete()
    .eq("organization_id", orgId.data)
    .eq("user_id", userId.data)
    .select("user_id");
  if (error) return fail(dbErrorMessage(error, "No se pudo quitar al miembro."));
  if (!data?.length) return fail("No se encontró la membresía.");
  revalidateUsers();
  return { ok: true };
}

const PILOT_ROLE_MESSAGE = "Para pilotos usa la pestaña Personal.";

/**
 * Rol de acceso al portal (Gerente ↔ Lector) de un miembro del cliente. Solo admin.
 * El alcance sale de la base: la membresía debe existir y ser ya de portal; nunca convierte de o a `client_pilot`.
 * Un cliente «Solo apps» no admite Lectores: no se cambia a `client_viewer`.
 */
export async function setMemberRole(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const rawRole = str(fd, "role");
  if (rawRole === "client_pilot") return fail(PILOT_ROLE_MESSAGE);
  const orgId = z.uuid().safeParse(str(fd, "organization_id"));
  const userId = z.uuid().safeParse(str(fd, "user_id"));
  const role = z.enum(PORTAL_ROLES).safeParse(rawRole);
  if (!orgId.success || !userId.success || !role.success) return fail("Solicitud no válida.");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");

  const { data: member, error: lookupError } = await sb
    .from("organization_members")
    .select("role")
    .eq("organization_id", orgId.data)
    .eq("user_id", userId.data)
    .maybeSingle();
  if (lookupError) return fail(dbErrorMessage(lookupError, "No se pudo cambiar el rol."));
  if (!member) return fail("No se encontró la membresía.");
  if (member.role === "client_pilot") return fail(PILOT_ROLE_MESSAGE);
  if (!(PORTAL_ROLES as readonly string[]).includes(member.role)) return fail("Solicitud no válida.");
  if (member.role === role.data) return { ok: true };
  if (role.data === "client_viewer") {
    const { data: org, error: orgError } = await sb.from("organizations").select("service_mode").eq("id", orgId.data).maybeSingle();
    if (orgError) return fail(dbErrorMessage(orgError, "No se pudo cambiar el rol."));
    if (!org) return fail("Solicitud no válida.");
    if (org.service_mode !== "full_platform") return fail(APP_ONLY_VIEWER_MESSAGE);
  }

  const { data, error } = await sb
    .from("organization_members")
    .update({ role: role.data })
    .eq("organization_id", orgId.data)
    .eq("user_id", userId.data)
    .in("role", [...PORTAL_ROLES])
    .select("user_id");
  if (error) return fail(dbErrorMessage(error, "No se pudo cambiar el rol."));
  if (!data?.length) return fail("No se encontró la membresía.");
  revalidateUsers();
  return { ok: true };
}

const NOT_MANAGER_MESSAGE = "Solo el Gerente de este cliente puede marcarse «También vuela».";
const FLIES_ERROR = "No se pudo guardar «También vuela».";

/**
 * Casilla «También vuela» de un Gerente en Accesos. Solo admin. La fila debe ser `client_manager` de ese cliente
 * (se confirma en la base, y la actualización vuelve a filtrar por rol). Casilla sin marcar → `flies = false`:
 * la base borra entonces sus asignaciones en los proyectos del cliente; conserva su acceso de Gerente.
 */
export async function setManagerFlies(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const orgId = z.uuid().safeParse(str(fd, "organization_id"));
  const userId = z.uuid().safeParse(str(fd, "user_id"));
  const rawFlies = str(fd, "flies");
  if (!orgId.success || !userId.success || (rawFlies !== undefined && rawFlies !== "true")) return fail("Solicitud no válida.");
  const flies = rawFlies === "true";
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");

  const { data: member, error: lookupError } = await sb
    .from("organization_members")
    .select("role")
    .eq("organization_id", orgId.data)
    .eq("user_id", userId.data)
    .maybeSingle();
  if (lookupError) return fail(dbErrorMessage(lookupError, FLIES_ERROR));
  if (member?.role !== "client_manager") return fail(NOT_MANAGER_MESSAGE);

  const { data, error } = await sb
    .from("organization_members")
    .update({ flies })
    .eq("organization_id", orgId.data)
    .eq("user_id", userId.data)
    .eq("role", "client_manager")
    .select("user_id");
  if (error) return fail(dbErrorMessage(error, FLIES_ERROR));
  if (!data?.length) return fail(NOT_MANAGER_MESSAGE);
  revalidateUsers();
  // Quitar la marca borra sus asignaciones: la pestaña «Pilotos asignados» de los proyectos cambia.
  revalidatePath(adminRoutes.projects, "layout");
  return { ok: true };
}

/**
 * «Eliminar usuario»: borra la cuenta por completo (datos en la base y usuario de Auth) y deja el correo libre.
 * Solo admin; pide escribir el correo. Ver `deleteUserAccount` para las guardas y la idempotencia.
 */
export async function deleteUser(fd: FormData): Promise<ActionWithMessage> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const id = z.uuid().safeParse(str(fd, "user_id"));
  if (!id.success) return fail("Solicitud no válida.");
  const service = createServiceClient();
  const sb = await createSessionClient();
  if (!service || !sb) return fail("El servicio no está configurado.");
  const result = await deleteUserAccount(sb, service, {
    userId: id.data,
    viewerId: gate.viewer.user.id,
    confirmEmail: str(fd, "confirm_email"),
  });
  revalidateUsers();
  revalidatePath(adminRoutes.changes);
  return result;
}

/**
 * «Reenviar acceso»: a una cuenta sin confirmar le reenvía la invitación (misma cuenta, sin duplicar);
 * a una confirmada le envía el correo de recuperación de contraseña. No envía a cuentas inactivas y
 * deja pasar un envío por usuario cada 5 minutos. Solo admin (se comprueba antes de leer nada).
 */
const no = (message: string): ResendResult => ({ ok: false, message });

export async function resendAccess(fd: FormData): Promise<ResendResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return no(gate.error.ok ? "No tienes permiso para esta acción." : gate.error.message);
  const id = z.uuid().safeParse(str(fd, "user_id"));
  if (!id.success) return no("Solicitud no válida.");

  const service = createServiceClient();
  const anon = createAnonClient();
  if (!service || !anon) return no("El servicio no está configurado.");

  const { data: profile, error: profileErr } = await service
    .from("profiles")
    .select("id, email, full_name, is_active")
    .eq("id", id.data)
    .maybeSingle();
  if (profileErr || !profile) return no(profileErr ? "No se pudo consultar la cuenta." : "No se encontró la cuenta.");
  const { data: authData, error: authErr } = await service.auth.admin.getUserById(id.data);
  if (authErr || !authData?.user) return no("No se pudo consultar la cuenta.");
  const authUser = authData.user;
  const email = profile.email;
  if (!email) return no("La cuenta no tiene correo registrado.");

  const decision = decideResend({
    isActive: profile.is_active,
    emailConfirmed: Boolean(authUser.email_confirmed_at),
    lastSentAt: lastSentAt(authUser),
    now: Date.now(),
  });
  if (decision.kind === "stop") return no(decision.message);
  if (!resendByUser.hit(id.data)) return no(COOLDOWN_MESSAGE);

  try {
    const { error } =
      decision.kind === "invite"
        ? await service.auth.admin.inviteUserByEmail(email, { data: { full_name: profile.full_name ?? undefined } })
        : await anon.auth.resetPasswordForEmail(email);
    if (error) {
      if (error.status === 429 || /rate_limit/i.test(error.code ?? "")) return no(RESET_RATE_MESSAGE);
      console.error("[reenviar acceso] Supabase rechazó el envío", { status: error.status, code: error.code });
      return no("No se pudo enviar el enlace. Inténtalo de nuevo más tarde.");
    }
  } catch {
    console.error("[reenviar acceso] fallo de red al enviar el correo");
    return no("No se pudo enviar el enlace. Inténtalo de nuevo más tarde.");
  }
  revalidateUsers();
  return { ok: true, message: `Se envió un enlace de acceso a ${email}.` };
}
