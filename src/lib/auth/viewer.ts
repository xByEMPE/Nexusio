import "server-only";
import { redirect } from "next/navigation";
import type { User } from "@supabase/supabase-js";
import { adminRoutes } from "@/lib/admin/routes";
import { inspectionsEnabled } from "@/lib/inspections/flag";
import type { Database } from "@/services/supabase/database.types";
import { createSessionClient } from "@/services/supabase/server";

export type PlatformRole = Database["public"]["Enums"]["platform_role"];
export type OrgMemberRole = Database["public"]["Enums"]["org_member_role"];

export type Viewer = {
  user: User;
  platformRole: PlatformRole | null;
  memberships: { organizationId: string; role: OrgMemberRole }[];
};

/**
 * Usuario con sesión, su rol de plataforma (solo si el perfil está activo) y sus membresías.
 * Con el módulo de inspecciones apagado devuelve solo el usuario (sin rol ni membresías).
 */
export async function getViewer(): Promise<Viewer | null> {
  const sb = await createSessionClient();
  if (!sb) return null;
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return null;
  // Con el módulo apagado no se consultan tablas de inspecciones (puede que ni existan).
  if (!inspectionsEnabled()) return { user, platformRole: null, memberships: [] };

  const [profile, members] = await Promise.all([
    sb.from("profiles").select("platform_role, is_active").eq("id", user.id).maybeSingle(),
    sb.from("organization_members").select("organization_id, role").eq("user_id", user.id),
  ]);

  return {
    user,
    platformRole: profile.data?.is_active ? (profile.data.platform_role ?? null) : null,
    memberships: (members.data ?? []).map((m) => ({ organizationId: m.organization_id, role: m.role })),
  };
}

/** Membresías que dan acceso al portal web: el piloto de cliente solo usa la app de vuelo. */
export function portalMemberships(memberships: Viewer["memberships"]): Viewer["memberships"] {
  return memberships.filter((m) => m.role !== "client_pilot");
}

/**
 * Cuenta solo de app: su único acceso es una membresía de piloto de cliente (sin rol de plataforma ni
 * membresía de portal). Puede activar su cuenta y fijar contraseña, pero no entra al portal web.
 * Perfil inactivo: platformRole llega null y la RLS de organization_members no devuelve membresías → false.
 */
export function isAppOnlyAccount(v: Pick<Viewer, "platformRole" | "memberships">): boolean {
  return (
    v.platformRole === null &&
    v.memberships.some((m) => m.role === "client_pilot") &&
    portalMemberships(v.memberships).length === 0
  );
}

/** Personal de NEXUS: admin o técnico activo. */
export async function requireStaff(): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) redirect("/admin/login");
  if (viewer.platformRole !== "admin" && viewer.platformRole !== "technician") {
    redirect("/admin/login?error=forbidden");
  }
  return viewer;
}

/** A dónde mandar a quien no es admin (null = admin, pasa). El técnico vuelve a proyectos. */
export function adminGateRedirect(platformRole: Viewer["platformRole"]): string | null {
  if (platformRole === "admin") return null;
  if (platformRole === "technician") return adminRoutes.projects;
  return "/admin/login?error=forbidden";
}

/** Solo admin activo de NEXUS (p. ej. el catálogo de sitios). */
export async function requireAdmin(): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) redirect("/admin/login");
  const to = adminGateRedirect(viewer.platformRole);
  if (to) redirect(to);
  return viewer;
}

/** Cliente: al menos una membresía con acceso al portal (no basta la de piloto). */
export async function requireClient(): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) redirect("/portal/login");
  if (portalMemberships(viewer.memberships).length === 0) redirect("/portal/login?error=forbidden");
  return viewer;
}

/**
 * Destino de inicio según el perfil; `null` si la cuenta no tiene acceso.
 * Pura: quien la llama pasa `inspectionsEnabled()` y si el correo está en ADMIN_EMAILS.
 */
export function homePathFor(
  v: Pick<Viewer, "platformRole" | "memberships"> & { isAdminEmail: boolean },
  enabled: boolean,
): string | null {
  if (v.platformRole === "service") return null;
  if (enabled && v.platformRole === "admin") return adminRoutes.clients;
  if (enabled && v.platformRole === "technician") return adminRoutes.projects;
  if (v.isAdminEmail) return "/admin";
  if (enabled && portalMemberships(v.memberships).length > 0) return "/portal";
  return null;
}
