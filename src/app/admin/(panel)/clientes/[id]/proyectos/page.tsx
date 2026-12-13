import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { PROJECT_STATUS_LABEL } from "@/lib/inspections/labels";
import { createSessionClient } from "@/services/supabase/server";

export const metadata = { title: "Proyectos del cliente" };

/** Pestaña Proyectos del cliente. La RLS limita a los técnicos a sus proyectos asignados. */
export default async function ClientProjectsPage({ params }: { params: Promise<{ id: string }> }) {
  assertInspectionsEnabled();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const viewer = await requireStaff();
  const isAdmin = viewer.platformRole === "admin";
  const sb = await createSessionClient();
  const { data, error } = sb
    ? await sb
        .from("projects")
        .select("id, name, code, status, start_date, inspections(count)")
        .eq("organization_id", id)
        .order("created_at", { ascending: false })
    : { data: null, error: { message: "sin cliente" } };

  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="label-caps">Proyectos</h2>
        {isAdmin && (
          <Link
            href={`${adminRoutes.projects}/nuevo-campo?cliente=${id}`}
            className="rounded-[2px] border border-accent-primary px-3 py-1.5 text-xs text-foreground hover:bg-accent-deep"
          >
            Nuevo proyecto
          </Link>
        )}
      </div>
      {error && <p className="mt-3 text-sm text-signal-critical">No fue posible cargar los proyectos.</p>}
      {data && data.length === 0 && (
        <div className="panel mt-3 p-10 text-center text-sm text-foreground-muted">
          {isAdmin ? "Este cliente aún no tiene proyectos." : "No tienes proyectos asignados de este cliente."}
        </div>
      )}
      {data && data.length > 0 && (
        <ul className="panel mt-3 divide-y divide-border-subtle">
          {data.map((p) => {
            const n = p.inspections[0]?.count ?? 0;
            return (
              <li key={p.id}>
                <Link href={adminRoutes.project(p.id)} className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-surface-raised">
                  <div className="min-w-0">
                    <div className="truncate font-medium">
                      {p.name} {p.code && <span className="font-mono text-xs text-foreground-subtle">{p.code}</span>}
                    </div>
                    <div className="text-xs text-foreground-subtle">
                      {PROJECT_STATUS_LABEL[p.status]}
                      {p.start_date && <span className="tabular"> · {p.start_date}</span>}
                    </div>
                  </div>
                  <span className="tabular whitespace-nowrap text-xs text-foreground-muted">
                    {n} {n === 1 ? "inspección" : "inspecciones"}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
