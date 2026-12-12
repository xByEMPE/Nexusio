"use server";

import { adminRoutes } from "@/lib/admin/routes";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { OrganizationInputSchema, ServiceModeSchema } from "@/contracts/inspections-admin";
import { dbErrorMessage, fail, requireAdminAction, type ActionResult } from "@/lib/inspections/admin-action";
import { createSessionClient } from "@/services/supabase/server";

const text = (fd: FormData, k: string) => String(fd.get(k) ?? "");

export async function createOrganization(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const parsed = OrganizationInputSchema.safeParse({ name: text(fd, "name"), slug: text(fd, "slug") });
  if (!parsed.success) {
    return fail("Revisa el nombre (2–120 caracteres) y el identificador (minúsculas, números y guiones, 2–60).");
  }
  const mode = ServiceModeSchema.safeParse(text(fd, "service_mode") || "full_platform");
  if (!mode.success) return fail("Elige un tipo de contrato válido.");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const { error } = await sb.from("organizations").insert({ ...parsed.data, service_mode: mode.data });
  if (error) {
    return fail(
      error.code === "23505"
        ? "Ya existe un cliente con ese identificador."
        : dbErrorMessage(error, "No se pudo crear el cliente."),
    );
  }
  revalidatePath(adminRoutes.clients);
  return { ok: true };
}

export async function renameOrganization(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const id = z.uuid().safeParse(text(fd, "id"));
  const name = OrganizationInputSchema.shape.name.safeParse(text(fd, "name"));
  if (!id.success || !name.success) return fail("Revisa el nombre (2–120 caracteres).");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const { data, error } = await sb.from("organizations").update({ name: name.data }).eq("id", id.data).select("id");
  if (error) return fail(dbErrorMessage(error, "No se pudo renombrar el cliente."));
  if (!data?.length) return fail("No se encontró el cliente.");
  revalidatePath(adminRoutes.clients);
  revalidatePath(adminRoutes.client(id.data), "layout");
  return { ok: true };
}

/** Cambia el tipo de contrato del cliente (`app_only` | `full_platform`). Solo admin. */
export async function setServiceMode(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const id = z.uuid().safeParse(text(fd, "id"));
  const mode = ServiceModeSchema.safeParse(text(fd, "service_mode"));
  if (!id.success || !mode.success) return fail("Elige un tipo de contrato válido.");
  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const { data, error } = await sb
    .from("organizations")
    .update({ service_mode: mode.data })
    .eq("id", id.data)
    .select("id");
  if (error) return fail(dbErrorMessage(error, "No se pudo cambiar el tipo de contrato."));
  if (!data?.length) return fail("No se encontró el cliente.");
  revalidatePath(adminRoutes.clients);
  revalidatePath(adminRoutes.client(id.data), "layout");
  return { ok: true };
}
