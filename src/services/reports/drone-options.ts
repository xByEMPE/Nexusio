import { createSessionClient } from "@/services/supabase/server";

/** Nombres del diccionario de drones (`drone_models`), con la sesión del usuario; `[]` sin cliente o con error. */
export async function loadDroneOptions(): Promise<string[]> {
  const sb = await createSessionClient();
  if (!sb) return [];
  const { data, error } = await sb.from("drone_models").select("name").order("name").limit(500);
  if (error || !data) return [];
  return data.map((d) => d.name);
}
