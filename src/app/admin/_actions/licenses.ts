"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { LicenseInputSchema } from "@/contracts/inspections-admin";
import { licenseErrorMessage } from "@/lib/admin/license-messages";
import { adminRoutes } from "@/lib/admin/routes";
import { fail, requireAdminAction, type ActionResult } from "@/lib/inspections/admin-action";
import { machineCapCode, machineCapDetail, machineCapErrorMessage } from "@/lib/inspections/license-rules";
import { createSessionClient } from "@/services/supabase/server";

const text = (fd: FormData, k: string) => String(fd.get(k) ?? "");
/** Campo numérico: vacío → undefined (deja actuar el default del esquema); otro texto → Number (NaN falla en Zod). */
const num = (fd: FormData, k: string) => {
  const v = text(fd, k).trim();
  return v === "" ? undefined : Number(v);
};

type Scope = { projectId: string; orgId: string };
type ScopeRow = { project_id: string; projects: { organization_id: string } | null } | null | undefined;

const toScope = (row: ScopeRow): Scope | null =>
  row?.project_id && row.projects?.organization_id ? { projectId: row.project_id, orgId: row.projects.organization_id } : null;

/** La pestaña Licencia del proyecto y las pestañas del cliente que muestran su saldo y sus controles. */
function revalidateLicense({ projectId, orgId }: Scope) {
  revalidatePath(adminRoutes.project(projectId, "licencia"));
  revalidatePath(adminRoutes.client(orgId));
  revalidatePath(adminRoutes.client(orgId, "licencias"));
  revalidatePath(adminRoutes.client(orgId, "equipos"));
}

type Session = NonNullable<Awaited<ReturnType<typeof createSessionClient>>>;

/** Proyecto y cliente de un control o de un lote (vía su licencia). */
async function scopeViaLicense(sb: Session, table: "license_controllers" | "license_leases", id: string): Promise<Scope | null> {
  const { data } = await sb.from(table).select("licenses!inner(project_id, projects!inner(organization_id))").eq("id", id).maybeSingle();
  return toScope(data?.licenses);
}

type DbError = { code?: string; message?: string; details?: string } | null;

/**
 * Error de tope de máquinas (`machines_over_project`) → texto con el tope del proyecto. N sale del detalle
 * del error; si no viene, se pide el tope actual. Null si el error es otro.
 */
async function machineCapFailure(sb: Session, projectId: string, error: DbError): Promise<string | null> {
  if (!machineCapCode(error)) return null;
  let cap: number | null = null;
  if (machineCapDetail(error) === null) {
    const { data } = await sb.rpc("project_machine_cap", { p: projectId });
    cap = typeof data === "number" ? data : null;
  }
  return machineCapErrorMessage(error, "park", cap);
}

/** Crea la licencia del proyecto o actualiza su contrato. Si estaba terminada y suben las máquinas, la reabre. */
export async function saveLicense(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const parsed = LicenseInputSchema.safeParse({
    project_id: text(fd, "project_id"),
    package: text(fd, "package"),
    machines_total: num(fd, "machines_total"),
    max_controllers: num(fd, "max_controllers"),
    lease_size: num(fd, "lease_size"),
  });
  if (!parsed.success) return fail("Revisa los valores: máquinas y controles mayores a 0, lote entre 1 y 100.");
  const { project_id, ...contract } = parsed.data;
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");

  const { data: project, error: lookupError } = await sb
    .from("projects")
    .select("organization_id, licenses(id, status, machines_total)")
    .eq("id", project_id)
    .maybeSingle();
  if (lookupError) return fail(licenseErrorMessage(lookupError, "No se pudo guardar la licencia."));
  if (!project) return fail("No se encontró el proyecto.");
  const scope = { projectId: project_id, orgId: project.organization_id };
  const current = project.licenses;

  if (!current) {
    const { error } = await sb.from("licenses").insert({ project_id, ...contract });
    if (error) {
      const capMessage = await machineCapFailure(sb, project_id, error);
      if (capMessage) return fail(capMessage);
      return fail(error.code === "23505" ? "Este proyecto ya tiene licencia." : licenseErrorMessage(error, "No se pudo crear la licencia."));
    }
  } else {
    const reopen = current.status === "finished" && contract.machines_total > current.machines_total;
    // Lote vacío en una licencia existente: conserva el actual (el 10 por defecto es solo para crear).
    const { lease_size, ...rest } = contract;
    const fields = num(fd, "lease_size") === undefined ? rest : { ...rest, lease_size };
    const { data, error } = await sb
      .from("licenses")
      .update(reopen ? { ...fields, status: "active" as const } : fields)
      .eq("id", current.id)
      .select("id");
    if (error) return fail((await machineCapFailure(sb, project_id, error)) ?? licenseErrorMessage(error, "No se pudo guardar la licencia."));
    if (!data?.length) return fail("No se encontró la licencia.");
  }
  revalidateLicense(scope);
  return { ok: true };
}

const STATUS_RESULT_MESSAGE = {
  active: "Licencia reactivada.",
  suspended: "Licencia suspendida.",
  // Reactivar con todas las máquinas confirmadas: el trigger licenses_finish_on_update la deja terminada.
  finished: "La licencia quedó terminada: ya tiene todas sus máquinas confirmadas.",
} as const;

/**
 * Suspender o reactivar. Una licencia terminada no cambia aquí: se reabre subiendo las máquinas.
 * El mensaje de éxito sale del estado que quedó guardado (no del pedido).
 */
export async function setLicenseStatus(fd: FormData): Promise<ActionResult | { ok: true; message: string }> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const id = z.uuid().safeParse(text(fd, "license_id"));
  const status = z.enum(["active", "suspended"]).safeParse(text(fd, "status"));
  if (!id.success || !status.success) return fail("Elige un estado válido.");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const { data: lic } = await sb.from("licenses").select("project_id, projects!inner(organization_id)").eq("id", id.data).maybeSingle();
  const scope = toScope(lic);
  if (!scope) return fail("No se encontró la licencia.");
  const { data, error } = await sb
    .from("licenses")
    .update({ status: status.data })
    .eq("id", id.data)
    .neq("status", "finished")
    .select("id, status");
  if (error) {
    return fail(
      (await machineCapFailure(sb, scope.projectId, error)) ?? licenseErrorMessage(error, "No se pudo cambiar el estado de la licencia."),
    );
  }
  const saved = data?.[0];
  if (!saved) return fail("La licencia ya está terminada: sube las máquinas contratadas para reabrirla.");
  revalidateLicense(scope);
  return { ok: true, message: STATUS_RESULT_MESSAGE[saved.status] };
}

async function controllerRpc(fd: FormData, fn: "admin_revoke_controller" | "admin_restore_controller", fallback: string): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const id = z.uuid().safeParse(text(fd, "controller_id"));
  if (!id.success) return fail("El control ya no existe.");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const scope = await scopeViaLicense(sb, "license_controllers", id.data);
  if (!scope) return fail("El control ya no existe.");
  const { error } = await sb.rpc(fn, { p_controller: id.data });
  if (error) return fail(licenseErrorMessage(error, fallback));
  revalidateLicense(scope);
  return { ok: true };
}

/** Quitar un control: ya no vuela este proyecto y su lote abierto pasa a perdido. */
export async function revokeController(fd: FormData): Promise<ActionResult> {
  return controllerRpc(fd, "admin_revoke_controller", "No se pudo quitar el control.");
}

/** Reactivar un control quitado, si cabe en el máximo de controles. */
export async function restoreController(fd: FormData): Promise<ActionResult> {
  return controllerRpc(fd, "admin_restore_controller", "No se pudo reactivar el control.");
}

/** Etiqueta del control (0–60 caracteres; vacía la borra). */
export async function setControllerLabel(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const id = z.uuid().safeParse(text(fd, "controller_id"));
  const label = z.string().trim().max(60).safeParse(text(fd, "label"));
  if (!id.success) return fail("El control ya no existe.");
  if (!label.success) return fail("La etiqueta no puede pasar de 60 caracteres.");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const scope = await scopeViaLicense(sb, "license_controllers", id.data);
  if (!scope) return fail("El control ya no existe.");
  const { data, error } = await sb
    .from("license_controllers")
    .update({ label: label.data || null })
    .eq("id", id.data)
    .select("id");
  if (error) return fail(licenseErrorMessage(error, "No se pudo guardar la etiqueta."));
  if (!data?.length) return fail("El control ya no existe.");
  revalidateLicense(scope);
  return { ok: true };
}

/** Liberar una turbina reservada: vuelve al lote del control que la reservó; si ese lote se perdió, queda en Lotes perdidos para devolverlo; si ya se cerró, vuelve al saldo disponible. */
export async function releaseReservation(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const id = z.uuid().safeParse(text(fd, "usage_id"));
  if (!id.success) return fail("Esa turbina ya no está reservada.");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const { data: usage } = await sb.from("license_usages").select("project_id, projects!inner(organization_id)").eq("id", id.data).maybeSingle();
  const scope = toScope(usage);
  if (!scope) return fail("Esa turbina ya no está reservada.");
  const { error } = await sb.rpc("license_release_reservation", { p_usage: id.data });
  if (error) return fail(licenseErrorMessage(error, "No se pudo liberar la reserva."));
  revalidateLicense(scope);
  return { ok: true };
}

/** Devolver al saldo las turbinas sin usar de un lote perdido. */
export async function releaseForfeited(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const id = z.uuid().safeParse(text(fd, "lease_id"));
  if (!id.success) return fail("Este lote ya se devolvió o ya no está perdido.");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const scope = await scopeViaLicense(sb, "license_leases", id.data);
  if (!scope) return fail("Este lote ya se devolvió o ya no está perdido.");
  const { data, error } = await sb.rpc("license_release_forfeited", { p_lease: id.data });
  if (error) return fail(licenseErrorMessage(error, "No se pudo devolver el lote al saldo."));
  // 0 devueltas: otro admin ya lo devolvió (o no quedaba nada sin usar).
  if (!data) return fail("Este lote ya se devolvió o ya no está perdido.");
  revalidateLicense(scope);
  return { ok: true };
}
