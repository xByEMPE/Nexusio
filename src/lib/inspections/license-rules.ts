/**
 * Tope de máquinas de la licencia: una licencia no cuenta más máquinas que los assets de los parques del
 * proyecto. La base lo exige con P0001 `machines_over_project` (detalle = tope) y `machines_under_license`
 * (detalle = máquinas de la licencia). Aquí solo se traducen al español.
 */

/** Qué se quita cuando salta `machines_under_license`: un parque del proyecto o una turbina de un parque. */
export type CapRemoval = "park" | "turbine";

const REMOVAL_TEXT: Record<CapRemoval, string> = { park: "este parque", turbine: "esta turbina" };

/** «1 máquina» / «N máquinas». */
export function machinesText(n: number): string {
  return n === 1 ? "1 máquina" : `${n} máquinas`;
}

/** Máximo del campo «Máquinas» del contrato: el tope, pero nunca por debajo de lo ya contratado (para poder guardar una licencia anterior). */
export function contractMachinesMax(cap: number | null, current: number | null): number | undefined {
  return cap === null ? undefined : Math.max(cap, current ?? 0);
}

/** Texto del error de tope `code` con `n` máquinas; null si `code` no es un error de tope. */
export function machineCapMessage(code: string, n: number, removal: CapRemoval = "park"): string | null {
  if (code === "machines_over_project") {
    return n === 0 ? "Liga primero un parque al proyecto." : `El proyecto tiene ${machinesText(n)} en sus parques; no se pueden contratar más.`;
  }
  if (code === "machines_under_license") {
    return `La licencia de este proyecto cuenta ${machinesText(n)}; bájala antes de quitar ${REMOVAL_TEXT[removal]}.`;
  }
  return null;
}

type DbError = { code?: string; message?: string; details?: string | null } | null | undefined;

/** Código del error de tope (`machines_over_project` / `machines_under_license`), o null si es otro error. */
export function machineCapCode(error: DbError): string | null {
  if (error?.code !== "P0001" || !error.message) return null;
  return machineCapMessage(error.message, 0) === null ? null : error.message;
}

/** N del error de tope (su `details`); null si no viene un entero. */
export function machineCapDetail(error: DbError): number | null {
  const raw = error?.details?.trim() ?? "";
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

/**
 * Mensaje de un error de tope de la base. N sale de `details`; si no viene, de `fallbackN`
 * (el tope o el total ya conocidos). Null si no es un error de tope o no hay N.
 */
export function machineCapErrorMessage(error: DbError, removal: CapRemoval = "park", fallbackN: number | null = null): string | null {
  const code = machineCapCode(error);
  if (!code) return null;
  const n = machineCapDetail(error) ?? fallbackN;
  return n === null ? null : machineCapMessage(code, n, removal);
}
