import { adminRoutes } from "@/lib/admin/routes";
import type { DeletionPreview, DeletionTarget, StepResult } from "@/lib/inspections/deletion-types";
import { runInspectionDeletion } from "./deletion";

type DbError = { code?: string; message?: string } | null | undefined;
type Rpc<T> = Promise<{ data?: T | null; error?: DbError }>;

/** Dependencias del flujo: RPC con la sesión del admin y Storage con la llave de servicio. */
export type FlowDeps = {
  preview: (t: DeletionTarget) => Rpc<DeletionPreview>;
  beginScope: (t: DeletionTarget, reason: string | null) => Rpc<string[]>;
  beginOne: (id: string, reason: string | null) => Promise<{ error?: DbError }>;
  listObjects: (id: string, limit: number) => Rpc<string[]>;
  removeObjects: (paths: string[]) => Promise<{ error?: { message?: string; statusCode?: string | number } | null; data?: unknown }>;
  finishOne: (id: string) => Rpc<{ status: string }>;
  deleteProjectRow: (id: string, reason: string | null) => Rpc<{ status: string }>;
  /**
   * Borra los archivos de reporte generados de la inspección (otro bucket, regenerables). Se llama antes de cerrar
   * sus filas; un fallo no detiene el borrado.
   */
  removeReports?: (inspectionId: string) => Promise<void>;
  mapError: (error: DbError, fallback: string) => string;
  sleep?: (ms: number) => Promise<void>;
  /** Presupuesto de tiempo de cada llamada (por omisión ~40 s), reloj y concurrencia inyectables. */
  budgetMs?: number;
  now?: () => number;
  concurrency?: number;
};

const NOT_FOUND = "No se encontró lo que quieres eliminar; quizá ya se eliminó.";
const PREVIEW_FAILED = "No se pudo calcular el resumen. Inténtalo de nuevo.";
const MISMATCH = "El nombre escrito no coincide. Escríbelo exactamente como aparece.";

/**
 * Un paso del borrado. Comprueba la confirmación por nombre EN EL SERVIDOR contra el nombre real y
 * procesa una inspección por llamada (el cliente repite hasta `done`), para no pasar el tiempo
 * límite de una Server Action. El estado vive en la base (marca `deleting_at`), así que se puede
 * reanudar: basta con repetir la llamada.
 */
export async function runDeletionStep(
  deps: FlowDeps,
  target: DeletionTarget,
  confirmName: string,
  reason?: string,
): Promise<StepResult> {
  const why = reason?.trim() ? reason.trim() : null;

  const pv = await deps.preview(target);
  if (pv.error) {
    // Solo «no encontrado» significa que ya se eliminó; cualquier otro error es transitorio.
    return { ok: false, message: pv.error.code === "P0002" ? NOT_FOUND : deps.mapError(pv.error, PREVIEW_FAILED) };
  }
  if (!pv.data) return { ok: false, message: NOT_FOUND };
  const preview = pv.data;
  if (confirmName !== preview.confirm_name) return { ok: false, message: MISMATCH };

  // Marca todo el alcance (el cliente deja de verlo de inmediato) y obtiene lo que falta.
  let ids: string[];
  if (target.kind === "inspection") {
    ids = [target.id];
  } else {
    const scope = await deps.beginScope(target, why);
    if (scope.error || !scope.data) {
      return { ok: false, message: deps.mapError(scope.error, "No se pudo iniciar la eliminación.") };
    }
    ids = scope.data;
  }

  const redirectFor = (): string | undefined => {
    if (target.kind === "inspection") {
      const p = preview.projects[0]?.id;
      return p ? adminRoutes.project(p, "inspecciones") : adminRoutes.projects;
    }
    if (target.kind === "project") return adminRoutes.projects;
    return undefined;
  };

  let remaining = ids.length;
  const id = ids[0];
  if (id !== undefined) {
    const run = await runInspectionDeletion({
      begin: async () => {
        const { error } = await deps.beginOne(id, why);
        if (error) throw error;
      },
      list: async (limit) => {
        const { data, error } = await deps.listObjects(id, limit);
        if (error) throw error;
        return data ?? [];
      },
      remove: (paths) => deps.removeObjects(paths),
      finish: async () => {
        // Reportes generados: con la inspección aún en la base; si fallan quedan huérfanos, no bloquean.
        try {
          await deps.removeReports?.(id);
        } catch {
          // Quien lo implementa ya registra el fallo.
        }
        const { data, error } = await deps.finishOne(id);
        if (error || !data) throw error ?? new Error("finish");
        return data;
      },
      sleep: deps.sleep,
      budgetMs: deps.budgetMs,
      now: deps.now,
      concurrency: deps.concurrency,
    });
    if (!run.ok) {
      return {
        ok: false,
        message: `${run.message} La inspección quedó marcada como «eliminación pendiente»: puedes reintentar.`,
      };
    }
    if (!run.done) {
      // Se agotó el tiempo de esta llamada: quedan archivos; el cliente repite el paso.
      return {
        ok: true,
        done: false,
        remaining: ids.length,
        filesPending: true,
        objectsLeft: Math.max(0, preview.objects - run.removed),
      };
    }
    remaining = ids.length - 1;
  }

  if (target.kind === "project") {
    if (remaining > 0) return { ok: true, done: false, remaining };
    const del = await deps.deleteProjectRow(target.id, why);
    if (del.error || !del.data) {
      return { ok: false, message: deps.mapError(del.error, "No se pudo eliminar el proyecto. Puedes reintentar.") };
    }
    return { ok: true, done: true, remaining: 0, redirectTo: redirectFor() };
  }

  const done = remaining === 0;
  const redirectTo = done ? redirectFor() : undefined;
  return redirectTo ? { ok: true, done, remaining, redirectTo } : { ok: true, done, remaining };
}
