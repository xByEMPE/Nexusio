/** Etiquetas del panel de clientes y licencias (texto visible en español). */

export const SERVICE_MODE_LABEL = { app_only: "Solo apps", full_platform: "App + plataforma" } as const;
export type ServiceMode = keyof typeof SERVICE_MODE_LABEL;

export const LICENSE_STATUS_LABEL = { active: "Activa", suspended: "Suspendida", finished: "Terminada" } as const;
export type LicenseStatus = keyof typeof LICENSE_STATUS_LABEL;

export const PACKAGE_LABEL = { a_three_stop: "A · Three stop", a_one_stop: "A · One stop", b_integral: "B · Integral" } as const;
export type LicensePackage = keyof typeof PACKAGE_LABEL;

/** Segundos de vuelo → «14 h 20 min», «45 min» o «0 min». */
export function formatFlightTime(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds / 60) : 0;
  const h = Math.floor(total / 60);
  const min = total % 60;
  return h > 0 ? `${h} h ${min} min` : `${min} min`;
}
