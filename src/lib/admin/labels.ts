/** Etiquetas del panel de clientes y licencias (texto visible en español). */

import type { LICENSE_PACKAGES, PortalMemberRole, SERVICE_MODES } from "@/contracts/inspections-admin";

/** Las claves salen de `SERVICE_MODES` (contrato): `satisfies` exige una etiqueta por valor y ninguna de más. */
export type ServiceMode = (typeof SERVICE_MODES)[number];
export const SERVICE_MODE_LABEL = { app_only: "Solo apps", full_platform: "App + plataforma" } as const satisfies Record<ServiceMode, string>;

/** Roles del portal del cliente (claves de `PORTAL_MEMBER_ROLES`). */
export const PORTAL_ROLE_LABEL = { client_manager: "Gerente", client_viewer: "Lector" } as const satisfies Record<PortalMemberRole, string>;

export const LICENSE_STATUS_LABEL = { active: "Activa", suspended: "Suspendida", finished: "Terminada" } as const;
export type LicenseStatus = keyof typeof LICENSE_STATUS_LABEL;

export type LicensePackage = (typeof LICENSE_PACKAGES)[number];
export const PACKAGE_LABEL = {
  a_three_stop: "A · Three stop",
  a_one_stop: "A · One stop",
  b_integral: "B · Integral",
} as const satisfies Record<LicensePackage, string>;

/** Segundos de vuelo → «14 h 20 min», «45 min» o «0 min». */
export function formatFlightTime(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds / 60) : 0;
  const h = Math.floor(total / 60);
  const min = total % 60;
  return h > 0 ? `${h} h ${min} min` : `${min} min`;
}
