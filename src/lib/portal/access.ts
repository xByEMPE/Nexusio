import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import type { PortalMemberRole, ServiceModeInput } from "@/contracts/inspections-admin";
import { requireClient, type Viewer } from "@/lib/auth/viewer";
import { createLogger } from "@/lib/observability/logger";
import { createSessionClient } from "@/services/supabase/server";

const log = createLogger("portal.data");

export const portalRoutes = {
  home: "/portal",
  credits: "/portal/creditos",
  pilots: "/portal/personal",
  equipment: "/portal/equipos",
} as const;

/**
 * Membresía con la que se arma el portal. Una persona pertenece a un solo cliente; si por datos cargados
 * a mano tuviera dos, manda la primera de Gerente y si no la primera de Lector. El piloto no cuenta.
 */
export function pickPortalMembership(memberships: Viewer["memberships"]): { organizationId: string; role: PortalMemberRole } | null {
  for (const role of ["client_manager", "client_viewer"] as const) {
    const m = memberships.find((x) => x.role === role);
    if (m) return { organizationId: m.organizationId, role };
  }
  return null;
}

export type PortalContext = { orgId: string; role: PortalMemberRole; serviceMode: ServiceModeInput };

type NavCtx = Pick<PortalContext, "role" | "serviceMode">;

/** Menú del portal: el Gerente ve sus secciones (sin Mis proyectos en «solo apps»); el Lector, ninguno. */
export function portalNav(ctx: NavCtx): { href: string; label: string }[] {
  if (ctx.role !== "client_manager") return [];
  return [
    ...(ctx.serviceMode === "app_only" ? [] : [{ href: portalRoutes.home, label: "Mis proyectos" }]),
    { href: portalRoutes.credits, label: "Créditos" },
    { href: portalRoutes.pilots, label: "Personal" },
    { href: portalRoutes.equipment, label: "Equipos" },
  ];
}

/** Inicio del portal: el Gerente «solo apps» no tiene proyectos que ver y empieza en Créditos. */
export function portalHome(ctx: NavCtx): string {
  return ctx.role === "client_manager" && ctx.serviceMode === "app_only" ? portalRoutes.credits : portalRoutes.home;
}

/**
 * Contexto del portal: membresía elegida y tipo de contrato de su cliente (RLS de la sesión).
 * `null` sin membresía de portal o si la base falla. Memorizado por petición.
 */
export const getPortalContext = cache(async (viewer: Viewer): Promise<PortalContext | null> => {
  const picked = pickPortalMembership(viewer.memberships);
  if (!picked) return null;
  const sb = await createSessionClient();
  if (!sb) {
    log.error("portal.no_session_client");
    return null;
  }
  const { data, error } = await sb.from("organizations").select("service_mode").eq("id", picked.organizationId).maybeSingle();
  if (error) {
    log.error("portal.context_failed", { code: error.code });
    return null;
  }
  if (!data) return null;
  return { orgId: picked.organizationId, role: picked.role, serviceMode: data.service_mode };
});

/** Secciones solo de Gerente (Créditos, Personal, Equipos): cualquier otro recibe 404. */
export async function requirePortalManager(): Promise<{ viewer: Viewer; ctx: PortalContext }> {
  const viewer = await requireClient();
  const ctx = await getPortalContext(viewer);
  if (!ctx || ctx.role !== "client_manager") notFound();
  return { viewer, ctx };
}
