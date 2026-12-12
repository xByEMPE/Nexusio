import "server-only";
import { cache } from "react";
import type { LicensePackage, LicenseStatus, ServiceMode } from "@/lib/admin/labels";
import { createSessionClient } from "@/services/supabase/server";

/** Forma de `admin_client_overview(p_org)` (jsonb). */
export type ClientOverview = {
  service_mode: ServiceMode;
  projects: {
    project_id: string;
    name: string;
    license: { package: LicensePackage; status: LicenseStatus } | null;
    contracted: number;
    confirmed: number;
    available: number;
  }[];
  totals: { available_active: number; active_controllers: number; pilots: number; client_flight_seconds: number };
};

export type OverviewResult = { status: "ok"; data: ClientOverview } | { status: "not_found" } | { status: "error" };

/** Fila del cliente (RLS de la sesión). Memorizada por petición: la comparten el layout y las pestañas. */
export const getClient = cache(async (id: string) => {
  const sb = await createSessionClient();
  if (!sb) return null;
  const { data } = await sb.from("organizations").select("id, name, slug, service_mode").eq("id", id).maybeSingle();
  return data;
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
  return { status: "ok", data: data as unknown as ClientOverview };
});
