import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { TabNav, type Tab } from "@/components/admin/TabNav";
import { SERVICE_MODE_LABEL } from "@/lib/admin/labels";
import { getClient } from "@/lib/admin/client-data";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";

/**
 * Ficha del cliente: migas, nombre, tipo de contrato y pestañas.
 * Cada tarea que crea la página de una pestaña agrega su entrada aquí (pestañas solo de admin con `adminOnly`).
 */
export default async function ClientLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  assertInspectionsEnabled();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const viewer = await requireStaff();
  const isAdmin = viewer.platformRole === "admin";
  const client = await getClient(id);
  if (client.status === "not_found") notFound();
  if (client.status === "error") {
    return (
      <div className="max-w-4xl">
        <nav aria-label="Migas" className="text-xs text-foreground-muted">
          <Link href={adminRoutes.clients} className="hover:text-foreground">
            Clientes
          </Link>
        </nav>
        <p className="mt-3 text-sm text-signal-critical">No fue posible cargar el cliente.</p>
      </div>
    );
  }
  const org = client.data;

  const tabs: (Tab & { adminOnly?: boolean })[] = [
    { href: adminRoutes.client(id), label: "Resumen" },
    { href: adminRoutes.client(id, "proyectos"), label: "Proyectos" },
    { href: adminRoutes.client(id, "licencias"), label: "Licencias", adminOnly: true },
    { href: adminRoutes.client(id, "personal"), label: "Personal", adminOnly: true },
    { href: adminRoutes.client(id, "equipos"), label: "Equipos", adminOnly: true },
    { href: adminRoutes.client(id, "accesos"), label: "Accesos", adminOnly: true },
  ];

  return (
    <div className="max-w-4xl">
      <nav aria-label="Migas" className="text-xs text-foreground-muted">
        <Link href={adminRoutes.clients} className="hover:text-foreground">
          Clientes
        </Link>
        <span aria-hidden="true"> › </span>
        <span className="text-foreground">{org.name}</span>
      </nav>
      <h1 className="mt-3 text-2xl font-medium">{org.name}</h1>
      <p className="mt-1 text-sm text-foreground-muted">
        <span className="font-mono">{org.slug}</span> · {SERVICE_MODE_LABEL[org.service_mode]}
      </p>
      <TabNav tabs={tabs.filter((t) => isAdmin || !t.adminOnly).map(({ href, label }) => ({ href, label }))} />
      <div className="mt-6">{children}</div>
    </div>
  );
}
