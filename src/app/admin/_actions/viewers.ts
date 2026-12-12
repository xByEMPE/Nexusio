"use server";

import { revalidatePath } from "next/cache";
import { AssignmentSchema } from "@/contracts/inspections-admin";
import { adminRoutes } from "@/lib/admin/routes";
import { dbErrorMessage, fail, requireAdminAction, type ActionResult } from "@/lib/inspections/admin-action";
import { revalidateProjectPaths } from "@/lib/inspections/revalidate";
import { createSessionClient } from "@/services/supabase/server";

const INVALID = "Solicitud no válida.";
const APP_ONLY_VIEWER_MESSAGE = "Este cliente es «Solo apps»: no admite Lectores.";

const field = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim() || undefined;

const parse = (fd: FormData) => AssignmentSchema.safeParse({ project_id: field(fd, "project_id"), user_id: field(fd, "user_id") });

/** Accesos del cliente (lista de Lectores) y la ficha del proyecto muestran estos registros. */
function revalidateViewer(projectId: string) {
  revalidatePath(adminRoutes.clients, "layout");
  revalidateProjectPaths(projectId);
}

type SessionClient = NonNullable<Awaited<ReturnType<typeof createSessionClient>>>;

/**
 * Comprueba que el usuario sea `client_viewer` del cliente dueño del proyecto. Devuelve el fallo a reportar,
 * o `null` si es Lector de ese cliente: un POST fabricado no puede tocar por aquí a un piloto ni al personal.
 */
async function viewerOfProjectClient(
  sb: SessionClient,
  projectId: string,
  userId: string,
  fallback: string,
): Promise<ActionResult | null> {
  const { data: project, error: projectError } = await sb
    .from("projects")
    .select("organization_id")
    .eq("id", projectId)
    .maybeSingle();
  if (projectError) return fail(dbErrorMessage(projectError, fallback));
  if (!project) return fail(INVALID);
  const { data: member, error: memberError } = await sb
    .from("organization_members")
    .select("role")
    .eq("organization_id", project.organization_id)
    .eq("user_id", userId)
    .maybeSingle();
  if (memberError) return fail(dbErrorMessage(memberError, fallback));
  if (member?.role !== "client_viewer") return fail(INVALID);
  return null;
}

/**
 * Registra a un Lector (`client_viewer`) en un proyecto. Solo admin. Solo inserta si el usuario es Lector del
 * cliente del proyecto; que el cliente no sea «solo apps» lo exige además el guard de `project_assignments`.
 */
export async function addViewerProject(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const parsed = parse(fd);
  if (!parsed.success) return fail(INVALID);
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const denied = await viewerOfProjectClient(sb, parsed.data.project_id, parsed.data.user_id, "No se pudo registrar el proyecto.");
  if (denied) return denied;
  const { error } = await sb.from("project_assignments").insert(parsed.data);
  if (error) {
    if (error.code === "23505") return fail("Ese Lector ya ve este proyecto.");
    if (error.code === "P0001") {
      return fail(/solo apps/i.test(error.message ?? "") ? APP_ONLY_VIEWER_MESSAGE : "Solo se registra un Lector de este cliente.");
    }
    return fail(dbErrorMessage(error, "No se pudo registrar el proyecto."));
  }
  revalidateViewer(parsed.data.project_id);
  return { ok: true };
}

/**
 * Quita a un Lector de un proyecto. Solo admin. Solo borra si el usuario es `client_viewer` del cliente del
 * proyecto: un POST fabricado no puede quitar por aquí a un piloto ni al personal asignado.
 */
export async function removeViewerProject(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const parsed = parse(fd);
  if (!parsed.success) return fail(INVALID);
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const { project_id, user_id } = parsed.data;
  const denied = await viewerOfProjectClient(sb, project_id, user_id, "No se pudo quitar el proyecto.");
  if (denied) return denied;

  const { data, error } = await sb
    .from("project_assignments")
    .delete()
    .eq("project_id", project_id)
    .eq("user_id", user_id)
    .select("user_id");
  if (error) return fail(dbErrorMessage(error, "No se pudo quitar el proyecto."));
  if (!data?.length) return fail("El Lector ya no ve este proyecto.");
  revalidateViewer(project_id);
  return { ok: true };
}
