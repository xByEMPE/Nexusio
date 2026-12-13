"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { adminRoutes } from "@/lib/admin/routes";
import { dbErrorMessage, fail, requireAdminAction, type ActionResult } from "@/lib/inspections/admin-action";
import { isClientFlyer } from "@/lib/inspections/assignable";
import { createSessionClient } from "@/services/supabase/server";

const NOT_PILOT = "Esa persona no es piloto de este cliente.";
const text = (fd: FormData, k: string) => String(fd.get(k) ?? "");

/**
 * Número de licencia de piloto (0–64 caracteres, recortado; vacío lo borra). Upsert en `pilot_profiles`.
 * El cliente del formulario no se cree: la base confirma que la persona vuela por ese cliente (`client_pilot`, o su
 * Gerente marcado «También vuela»).
 */
export async function setPilotLicenseNumber(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const orgId = z.uuid().safeParse(text(fd, "organization_id"));
  const userId = z.uuid().safeParse(text(fd, "user_id"));
  const number = z.string().trim().max(64).safeParse(text(fd, "license_number"));
  if (!orgId.success || !userId.success) return fail(NOT_PILOT);
  if (!number.success) return fail("El número de licencia no puede pasar de 64 caracteres.");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");

  const { data: member, error: lookupError } = await sb
    .from("organization_members")
    .select("role, flies")
    .eq("organization_id", orgId.data)
    .eq("user_id", userId.data)
    .maybeSingle();
  if (lookupError) return fail(dbErrorMessage(lookupError, "No se pudo guardar el número de licencia."));
  if (!member || !isClientFlyer(member)) return fail(NOT_PILOT);

  const { error } = await sb
    .from("pilot_profiles")
    .upsert({ user_id: userId.data, license_number: number.data || null, updated_by: gate.viewer.user.id }, { onConflict: "user_id" });
  if (error) return fail(dbErrorMessage(error, "No se pudo guardar el número de licencia."));
  revalidatePath(adminRoutes.client(orgId.data, "personal"));
  return { ok: true };
}
