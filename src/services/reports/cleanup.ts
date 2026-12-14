import type { SupabaseClient } from "@supabase/supabase-js";
import { createLogger } from "@/lib/observability/logger";
import type { Database } from "@/services/supabase/database.types";
import { REPORTS_BUCKET, reportFolder } from "./paths";

const log = createLogger("api.request");

/** Objetos por página al listar y por llamada al borrar. */
const PAGE = 100;

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String((e as { message?: unknown } | null)?.message ?? e);

/**
 * Borra del bucket `inspection-reports` todo lo que hay en la carpeta `{proyecto}/{inspección}/` con el cliente de
 * SERVICIO: cada versión de cada reporte y los huérfanos (subidas que vencieron su plazo y llegaron después). Lista
 * por páginas de 100 y borra en tandas de 100; las subcarpetas no se tocan (no las hay). Se llama al borrar la
 * inspección, antes de cerrar sus filas (aún existe para leer su proyecto). Idempotente. Nunca lanza: un fallo se
 * registra y el borrado de la inspección sigue (son archivos regenerables).
 */
export async function removeReportFiles(db: SupabaseClient<Database>, inspectionId: string): Promise<void> {
  try {
    const { data, error } = await db.from("inspections").select("project_id").eq("id", inspectionId).maybeSingle();
    if (error) throw error;
    if (!data) return;
    const folder = reportFolder(data.project_id, inspectionId);
    const bucket = db.storage.from(REPORTS_BUCKET);

    // Primero se lista todo (los offsets no se mueven mientras no se borra) y luego se borra.
    const paths: string[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const { data: page, error: listError } = await bucket.list(folder, {
        limit: PAGE,
        offset,
        sortBy: { column: "name", order: "asc" },
      });
      if (listError) throw listError;
      // Las carpetas vienen con id null.
      for (const o of page ?? []) if (o.id !== null) paths.push(`${folder}/${o.name}`);
      if (!page || page.length < PAGE) break;
    }
    for (let i = 0; i < paths.length; i += PAGE) {
      const { error: removeError } = await bucket.remove(paths.slice(i, i + PAGE));
      if (removeError) throw removeError;
    }
  } catch (e) {
    log.warn("reports.files_remove_failed", { inspectionId, message: messageOf(e) });
  }
}
