import { redirect } from "next/navigation";
import { adminRoutes } from "@/lib/admin/routes";
import { isAdminEmail } from "@/lib/admin-auth";
import { getViewer, homePathFor } from "@/lib/auth/viewer";
import { inspectionsEnabled } from "@/lib/inspections/flag";

export const dynamic = "force-dynamic";

/**
 * `/admin` es un distribuidor: el personal de NEXUS (con inspecciones encendidas) va a su inicio del panel,
 * quien solo está en ADMIN_EMAILS va a Solicitudes y cualquier otra cuenta vuelve al login.
 * Los enlaces viejos `/admin?estado=…` (filtro de Solicitudes) siguen funcionando.
 */
export default async function AdminIndexPage({ searchParams }: { searchParams: Promise<{ estado?: string | string[] }> }) {
  const { estado } = await searchParams;
  const state = Array.isArray(estado) ? estado[0] : estado;
  if (state) redirect(`${adminRoutes.requests}?estado=${encodeURIComponent(state)}`);

  const viewer = await getViewer();
  if (!viewer) redirect("/admin/login");
  const byEmail = isAdminEmail(viewer.user.email);
  if (inspectionsEnabled() && (viewer.platformRole === "admin" || viewer.platformRole === "technician")) {
    const home = homePathFor({ ...viewer, isAdminEmail: byEmail }, true);
    if (home) redirect(home);
  }
  if (byEmail) redirect(adminRoutes.requests);
  redirect("/admin/login?error=forbidden");
}
