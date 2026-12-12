import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { TabNav, type Tab } from "@/components/admin/TabNav";
import { DeleteDialog } from "@/components/inspections/admin/DeleteDialog";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled, deleteEnabled } from "@/lib/inspections/flag";
import { PROJECT_STATUS_LABEL } from "@/lib/inspections/labels";
import { createSessionClient } from "@/services/supabase/server";

// El botón «Eliminar proyecto» vive en esta cabecera: sus acciones de borrado heredan este límite.
export const maxDuration = 300;

/**
 * Ficha del proyecto: migas, nombre, datos clave, borrado y pestañas. Vive en el grupo `(ficha)` para que
 * el detalle de inspección y su visor (`../inspecciones/[inspectionId]`) conserven su propia cabecera.
 * Cada tarea que crea la página de una pestaña agrega su entrada aquí (pestañas solo de admin con `adminOnly`).
 */
export default async function ProjectLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  assertInspectionsEnabled();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const viewer = await requireStaff();
  const isAdmin = viewer.platformRole === "admin";
  const canDelete = deleteEnabled();
  const sb = await createSessionClient();
  if (!sb) notFound();

  const { data: project } = await sb
    .from("projects")
    .select("id, name, code, status, start_date, end_date, organization_id, organizations(name)")
    .eq("id", id)
    .maybeSingle();
  if (!project) notFound();

  const tabs: (Tab & { adminOnly?: boolean })[] = [
    { href: adminRoutes.project(id), label: "Resumen" },
    { href: adminRoutes.project(id, "inspecciones"), label: "Inspecciones" },
    { href: adminRoutes.project(id, "licencia"), label: "Licencia", adminOnly: true },
    { href: adminRoutes.project(id, "pilotos"), label: "Pilotos asignados" },
  ];

  return (
    <div>
      <nav aria-label="Migas" className="text-xs text-foreground-muted">
        <Link href={adminRoutes.clients} className="hover:text-foreground">
          Clientes
        </Link>
        <span aria-hidden="true"> › </span>
        <Link href={adminRoutes.client(project.organization_id)} className="hover:text-foreground">
          {project.organizations?.name ?? "Cliente"}
        </Link>
        <span aria-hidden="true"> › </span>
        <span className="text-foreground">{project.name}</span>
      </nav>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
        <h1 className="text-2xl font-medium">{project.name}</h1>
        {isAdmin && canDelete && <DeleteDialog kind="project" id={project.id} label="Eliminar proyecto" />}
      </div>
      <p className="mt-1 text-sm text-foreground-muted">
        {project.organizations?.name} · {PROJECT_STATUS_LABEL[project.status]}
        {project.code && <span className="font-mono"> · {project.code}</span>}
        {project.start_date && <span className="tabular"> · {project.start_date}{project.end_date ? ` → ${project.end_date}` : ""}</span>}
      </p>
      <TabNav tabs={tabs.filter((t) => isAdmin || !t.adminOnly).map(({ href, label }) => ({ href, label }))} />
      <div className="mt-6">{children}</div>
    </div>
  );
}
