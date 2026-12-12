import "server-only";
import { cache } from "react";
import { z } from "zod";
import { LICENSE_PACKAGES, SERVICE_MODES } from "@/contracts/inspections-admin";
import { createSessionClient } from "@/services/supabase/server";

/** Forma de `admin_client_overview(p_org)` (jsonb). Se valida al leerla: un cambio de la RPC no pasa en silencio. */
const ClientOverviewSchema = z.object({
  service_mode: z.enum(SERVICE_MODES),
  projects: z.array(
    z.object({
      project_id: z.string(),
      name: z.string(),
      license: z.object({ package: z.enum(LICENSE_PACKAGES), status: z.enum(["active", "suspended", "finished"]) }).nullable(),
      contracted: z.number(),
      confirmed: z.number(),
      available: z.number(),
    }),
  ),
  totals: z.object({
    available_active: z.number(),
    active_controllers: z.number(),
    pilots: z.number(),
    client_flight_seconds: z.number(),
  }),
});
export type ClientOverview = z.infer<typeof ClientOverviewSchema>;

export type OverviewResult = { status: "ok"; data: ClientOverview } | { status: "not_found" } | { status: "error" };

type ClientRow = { id: string; name: string; slug: string; service_mode: ClientOverview["service_mode"] };
export type ClientResult = { status: "ok"; data: ClientRow } | { status: "not_found" } | { status: "error" };

/**
 * Fila del cliente (RLS de la sesión). Memorizada por petición: la comparten el layout y las pestañas.
 * Distingue «no existe o no es visible» (`not_found` → 404) de un fallo de la base (`error` → aviso).
 */
export const getClient = cache(async (id: string): Promise<ClientResult> => {
  const sb = await createSessionClient();
  if (!sb) return { status: "error" };
  const { data, error } = await sb.from("organizations").select("id, name, slug, service_mode").eq("id", id).maybeSingle();
  if (error) return { status: "error" };
  return data ? { status: "ok", data } : { status: "not_found" };
});

/**
 * Resumen de licencias y personal del cliente. Solo admin: la RPC rechaza a cualquier otro (42501),
 * así que el llamador debe comprobar `platformRole === "admin"` antes. P0002 → cliente inexistente.
 */
export const getClientOverview = cache(async (id: string): Promise<OverviewResult> => {
  const sb = await createSessionClient();
  if (!sb) return { status: "error" };
  const { data, error } = await sb.rpc("admin_client_overview", { p_org: id });
  if (error) return error.code === "P0002" ? { status: "not_found" } : { status: "error" };
  const parsed = ClientOverviewSchema.safeParse(data);
  return parsed.success ? { status: "ok", data: parsed.data } : { status: "error" };
});
