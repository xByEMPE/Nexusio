import { AdminHeader } from "@/components/admin/AdminHeader";
import { AdminNav } from "@/components/admin/AdminNav";
import { isAdminEmail } from "@/lib/admin-auth";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";

export const dynamic = "force-dynamic";

/** Panel por cliente (Clientes, Proyectos, Parques, Equipo NEXUS, Registro de cambios): solo personal de NEXUS. */
export default async function PanelLayout({ children }: { children: React.ReactNode }) {
  assertInspectionsEnabled();
  const viewer = await requireStaff();
  return (
    <>
      <AdminHeader email={viewer.user.email} />
      <AdminNav isAdmin={viewer.platformRole === "admin"} showRequests={isAdminEmail(viewer.user.email)} />
      <main className="w-full px-4 py-6 md:px-6 md:py-8">{children}</main>
    </>
  );
}
