import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import { machineSpecsRow, type MachineRow } from "./form";

type Client = SupabaseClient<Database>;

export type InsertMachinesResult =
  | { ok: true; created: { id: string; name: string }[] }
  | { ok: false; message: string; error: { code?: string } | null; created: { id: string; name: string }[] };

/**
 * Crea las máquinas (turbinas) de un parque y sus especificaciones. Único camino de alta de máquinas de un
 * «Nuevo parque», en la pantalla Parques y en el asistente, sean renglones escritos o la numeración por defecto.
 * Si las especificaciones fallan, las máquinas ya creadas se devuelven en `created` para que el llamador decida.
 */
export async function insertMachines(sb: Client, organizationId: string, siteId: string, machines: MachineRow[]): Promise<InsertMachinesResult> {
  const { data, error } = await sb
    .from("assets")
    .insert(
      machines.map((m) => ({
        organization_id: organizationId,
        site_id: siteId,
        kind: "wind_turbine" as const,
        name: m.name,
      })),
    )
    .select("id, name");
  if (error || !data) return { ok: false, message: "No se pudieron crear las máquinas.", error, created: [] };
  const byName = new Map(machines.map((m) => [m.name, m]));
  const specs = data.map((a) => machineSpecsRow(a.id, byName.get(a.name)!)).filter((r) => r !== null);
  if (specs.length > 0) {
    const { error: specsErr } = await sb.from("wind_turbine_specs").insert(specs);
    if (specsErr) return { ok: false, message: "Las máquinas se crearon, pero no sus especificaciones.", error: specsErr, created: data };
  }
  return { ok: true, created: data };
}
