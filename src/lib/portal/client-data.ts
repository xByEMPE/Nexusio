import "server-only";
import { cache } from "react";
import { z } from "zod";
import { LICENSE_PACKAGES } from "@/contracts/inspections-admin";
import { createLogger } from "@/lib/observability/logger";
import { createSessionClient } from "@/services/supabase/server";

const log = createLogger("portal.data");

/*
 * Lectura de Créditos, Personal y Equipos del portal. Las RPC `portal_client_*` solo responden al Gerente
 * del cliente (42501 para cualquier otro); el llamador ya pasó por `requirePortalManager`.
 * Filas con `z.strictObject`: una clave de más o de menos (p. ej. un dato interno filtrado) no pasa en silencio.
 */

/** Conteo: entero no negativo. */
const count = z.number().int().nonnegative();
/** Saldo: entero que puede ser negativo (los excedentes confirmados lo dejan bajo cero a propósito). */
const balance = z.number().int();

/** Forma de `portal_client_credits(p_org)` (jsonb). */
const PortalCreditsSchema = z.strictObject({
  projects: z.array(
    z.strictObject({
      project_id: z.string(),
      name: z.string(),
      license: z.strictObject({ package: z.enum(LICENSE_PACKAGES), status: z.enum(["active", "suspended", "finished"]) }).nullable(),
      contracted: count,
      confirmed: count,
      available: balance,
    }),
  ),
  available_active: balance,
});
export type PortalCredits = z.infer<typeof PortalCreditsSchema>;

/** Un piloto de `portal_client_pilots(p_org)` (jsonb). */
const PortalPilotSchema = z.strictObject({
  user_id: z.string(),
  full_name: z.string().nullable(),
  email: z.string().nullable(),
  is_active: z.boolean(),
  /** Gerente del cliente marcado «También vuela»: aparece en Personal con la etiqueta «Gerente». */
  is_manager: z.boolean(),
  license_number: z.string().nullable(),
  flight_seconds: z.number().nonnegative(),
  projects: z.array(z.strictObject({ id: z.string(), name: z.string() })),
  /** Última entrada a la app (`null` si nunca entró), con la versión y el equipo que reportó. */
  app_last_seen_at: z.string().nullable(),
  app_version: z.string().nullable(),
  app_device: z.string().nullable(),
});
export type PortalPilot = z.infer<typeof PortalPilotSchema>;

/** Forma de `portal_client_equipment(p_org)` (jsonb). */
const PortalEquipmentSchema = z.strictObject({
  controllers: z.array(
    z.strictObject({
      rc_serial: z.string(),
      label: z.string().nullable(),
      project_name: z.string(),
      status: z.enum(["active", "revoked"]),
      activated_at: z.string(),
      last_seen_at: z.string().nullable(),
      open_permits: count,
    }),
  ),
  drones: z.array(z.strictObject({ aircraft_serial: z.string(), last_seen_at: z.string().nullable() })),
});
export type PortalEquipment = z.infer<typeof PortalEquipmentSchema>;

export type PortalResult<T> = { status: "ok"; data: T } | { status: "error" };

/** Error de la RPC, sin cliente de sesión o forma inesperada → `error`, y la página muestra su aviso. */
async function portalRpc<T>(
  fn: "portal_client_credits" | "portal_client_pilots" | "portal_client_equipment",
  orgId: string,
  schema: z.ZodType<T>,
): Promise<PortalResult<T>> {
  const sb = await createSessionClient();
  if (!sb) {
    log.error("portal.no_session_client", { fn });
    return { status: "error" };
  }
  const { data, error } = await sb.rpc(fn, { p_org: orgId });
  if (error) {
    log.error("portal.rpc_failed", { fn, code: error.code });
    return { status: "error" };
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    log.error("portal.rpc_shape", { fn });
    return { status: "error" };
  }
  return { status: "ok", data: parsed.data };
}

/** Créditos por proyecto y disponibles en licencias activas (solo Gerente). */
export const getPortalCredits = cache(
  (orgId: string): Promise<PortalResult<PortalCredits>> => portalRpc("portal_client_credits", orgId, PortalCreditsSchema),
);

/** Pilotos del cliente con sus horas de vuelo y proyectos (solo Gerente). */
export const getPortalPilots = cache(
  (orgId: string): Promise<PortalResult<PortalPilot[]>> => portalRpc("portal_client_pilots", orgId, z.array(PortalPilotSchema)),
);

/** Controles y drones del cliente (solo Gerente). */
export const getPortalEquipment = cache(
  (orgId: string): Promise<PortalResult<PortalEquipment>> => portalRpc("portal_client_equipment", orgId, PortalEquipmentSchema),
);
