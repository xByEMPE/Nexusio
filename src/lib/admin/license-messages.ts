import { dbErrorMessage } from "@/lib/inspections/admin-action";

/** Errores de las RPC de licencias (P0001/P0002 con el motivo en `message`) → texto para el admin. */
const BY_MESSAGE: Record<string, string> = {
  controller_limit: "Sube el número de controles o quita otro primero",
  lease_not_forfeited: "Este lote ya se devolvió o ya no está perdido.",
  usage_not_reserved: "Esa turbina ya no está reservada.",
  controller_not_found: "El control ya no existe.",
};

/** Traduce errores de licencias; lo demás pasa por `dbErrorMessage`. */
export function licenseErrorMessage(error: { code?: string; message?: string } | null | undefined, fallback: string): string {
  if ((error?.code === "P0001" || error?.code === "P0002") && error.message && error.message in BY_MESSAGE) {
    return BY_MESSAGE[error.message]!;
  }
  if (error?.code === "23514") return "Revisa los valores: máquinas y controles mayores a 0, lote entre 1 y 100.";
  return dbErrorMessage(error, fallback);
}
