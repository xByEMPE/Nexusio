import type { SupabaseClient } from "@supabase/supabase-js";
import { createLogger } from "@/lib/observability/logger";
import type { Database } from "@/services/supabase/database.types";
import { REPORT_VARIANTS, REPORTS_BUCKET, reportPath } from "./paths";

const log = createLogger("api.request");

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String((e as { message?: unknown } | null)?.message ?? e);

/**
 * Borra del bucket `inspection-reports` los archivos de reporte de una inspección (las 4 rutas fijas: es/en ×
 * pdf/xlsx, las mismas que usa el orquestador) con el cliente de SERVICIO. Se llama al borrar la inspección,
 * antes de cerrar sus filas (aún existe para leer su proyecto). Idempotente: Storage ignora las rutas que no
 * existen. Nunca lanza: un fallo se registra y el borrado de la inspección sigue (son archivos regenerables).
 */
export async function removeReportFiles(db: SupabaseClient<Database>, inspectionId: string): Promise<void> {
  try {
    const { data, error } = await db.from("inspections").select("project_id").eq("id", inspectionId).maybeSingle();
    if (error) throw error;
    if (!data) return;
    const paths = REPORT_VARIANTS.map((v) => reportPath(data.project_id, inspectionId, v.lang, v.format)).sort();
    const { error: removeError } = await db.storage.from(REPORTS_BUCKET).remove(paths);
    if (removeError) throw removeError;
  } catch (e) {
    log.warn("reports.files_remove_failed", { inspectionId, message: messageOf(e) });
  }
}
