import "server-only";
import { cache } from "react";
import { createSessionClient } from "@/services/supabase/server";

/**
 * Proyecto de la ficha (RLS de la sesión). Memorizado por petición: el layout y la pestaña abierta lo
 * comparten en una sola consulta. Trae las columnas que usan la cabecera y las pestañas.
 * `null` si no existe o la sesión no lo ve.
 */
export const getProject = cache(async (id: string) => {
  const sb = await createSessionClient();
  if (!sb) return null;
  const { data } = await sb
    .from("projects")
    .select(
      "id, name, code, status, start_date, end_date, contacts, organization_id, default_pilot_name, default_assistant_name, default_drone_model, organizations(name)",
    )
    .eq("id", id)
    .maybeSingle();
  return data;
});
