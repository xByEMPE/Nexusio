"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { adminRoutes } from "@/lib/admin/routes";
import { fail, requireStaffAction, type ActionResult } from "@/lib/inspections/admin-action";
import { closureErrorMessage, parseRequiredBlades } from "@/lib/inspections/upload-closure";
import { createSessionClient } from "@/services/supabase/server";

const Ids = z.object({ project_id: z.uuid(), inspection_id: z.uuid() });
const BladesIds = z.object({ project_id: z.uuid(), asset_id: z.uuid() });

/** Reabre la carga de una máquina cerrada. La base decide el permiso; va con la sesión del usuario. */
export async function reopenInspectionUpload(fd: FormData): Promise<ActionResult> {
  const gate = await requireStaffAction();
  if ("error" in gate) return gate.error;
  const parsed = Ids.safeParse({ project_id: fd.get("project_id"), inspection_id: fd.get("inspection_id") });
  if (!parsed.success) return fail("Datos no válidos.");
  const sb = await createSessionClient();
  if (!sb) return fail("No fue posible guardar el cambio.");
  const { error } = await sb.rpc("reopen_inspection_upload", { p_inspection: parsed.data.inspection_id });
  if (error) return fail(closureErrorMessage(error.message));
  revalidatePath(adminRoutes.project(parsed.data.project_id, "inspecciones"));
  return { ok: true };
}

/** Define qué palas se inspeccionan en una turbina del proyecto. */
export async function setRequiredBlades(fd: FormData): Promise<ActionResult> {
  const gate = await requireStaffAction();
  if ("error" in gate) return gate.error;
  const parsed = BladesIds.safeParse({ project_id: fd.get("project_id"), asset_id: fd.get("asset_id") });
  if (!parsed.success) return fail("Datos no válidos.");
  const blades = parseRequiredBlades(fd);
  if (!blades) return fail(closureErrorMessage("invalid_blades"));
  const sb = await createSessionClient();
  if (!sb) return fail("No fue posible guardar el cambio.");
  const { error } = await sb.rpc("set_turbine_required_blades", {
    p_project: parsed.data.project_id,
    p_asset: parsed.data.asset_id,
    p_blades: blades,
  });
  if (error) return fail(closureErrorMessage(error.message));
  revalidatePath(adminRoutes.project(parsed.data.project_id, "inspecciones"));
  return { ok: true };
}
