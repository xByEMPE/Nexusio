import { createLogger } from "@/lib/observability/logger";
import { createSessionClient } from "@/services/supabase/server";

const log = createLogger("api.request");
const collator = new Intl.Collator("es", { numeric: true });

/** Nombres del diccionario de drones (`drone_models`), con la sesión del usuario; `[]` sin cliente o con error. */
export async function loadDroneOptions(): Promise<string[]> {
  const sb = await createSessionClient();
  if (!sb) return [];
  const { data, error } = await sb.from("drone_models").select("name").limit(500);
  if (error || !data) {
    if (error) log.error("drone_options.load_failed", { message: error.message, code: error.code });
    return [];
  }
  return data.map((d) => d.name).sort(collator.compare);
}
