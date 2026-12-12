/** Etiquetas del portal del cliente (sin `server-only`: funciones puras). */

import { LICENSE_STATUS_LABEL, type LicenseStatus } from "@/lib/admin/labels";

/** Estado de la licencia de un proyecto en Créditos: «activa», «suspendida», «terminada» o «sin licencia». */
export function creditStateLabel(license: { status: LicenseStatus } | null): string {
  return license ? LICENSE_STATUS_LABEL[license.status].toLowerCase() : "sin licencia";
}
