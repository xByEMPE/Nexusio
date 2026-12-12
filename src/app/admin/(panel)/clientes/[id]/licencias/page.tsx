import { adminRoutes } from "@/lib/admin/routes";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { getClientOverview } from "@/lib/admin/client-data";
import { LICENSE_STATUS_LABEL, PACKAGE_LABEL } from "@/lib/admin/labels";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";

export const metadata = { title: "Licencias del cliente" };

/** Pestaña Licencias (solo admin): una fila por proyecto con licencia. */
export default async function ClientLicensesPage({ params }: { params: Promise<{ id: string }> }) {
  assertInspectionsEnabled();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const viewer = await requireStaff();
  if (viewer.platformRole !== "admin") notFound();

  const overview = await getClientOverview(id);
  if (overview.status === "not_found") notFound();
  if (overview.status === "error") return <p className="text-sm text-signal-critical">No fue posible cargar las licencias.</p>;

  const rows = overview.data.projects.flatMap((p) => (p.license ? [{ ...p, license: p.license }] : []));
  if (rows.length === 0) {
    return <div className="panel p-10 text-center text-sm text-foreground-muted">Este cliente aún no tiene licencias.</div>;
  }

  return (
    <section>
      <p className="text-xs text-foreground-subtle">Máquinas contratadas / confirmadas / disponibles</p>
      <ul className="panel mt-3 divide-y divide-border-subtle">
      {rows.map((p) => (
        <li key={p.project_id}>
          <Link href={adminRoutes.project(p.project_id, "licencia")} className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-surface-raised">
            <div className="min-w-0">
              <div className="truncate font-medium">{p.name}</div>
              <div className="text-xs text-foreground-subtle">
                {PACKAGE_LABEL[p.license.package]} · {LICENSE_STATUS_LABEL[p.license.status]}
              </div>
            </div>
            <span className="tabular whitespace-nowrap text-xs text-foreground-muted" title="contratadas / confirmadas / disponibles">
              {p.contracted} / {p.confirmed} / {p.available}
            </span>
          </Link>
        </li>
      ))}
      </ul>
    </section>
  );
}
