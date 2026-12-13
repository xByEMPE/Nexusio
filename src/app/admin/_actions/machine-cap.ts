import { machineCapCode, machineCapDetail, machineCapErrorMessage, type CapRemoval } from "@/lib/inspections/license-rules";

type DbError = { code?: string; message?: string; details?: string | null } | null | undefined;

/**
 * Error de tope de máquinas → texto en español. N sale del detalle del error; si no viene, se pide una
 * sola vez con `lookupN`. Null si el error es otro (o no hay N).
 */
export async function capFailureMessage(error: DbError, removal: CapRemoval, lookupN: () => Promise<number | null>): Promise<string | null> {
  if (!machineCapCode(error)) return null;
  const n = machineCapDetail(error) ?? (await lookupN());
  return machineCapErrorMessage(error, removal, n);
}
