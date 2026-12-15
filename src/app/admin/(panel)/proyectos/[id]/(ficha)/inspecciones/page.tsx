import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { ActionForm, SelectField } from "@/components/inspections/admin/ActionForm";
import { DeleteDialog } from "@/components/inspections/admin/DeleteDialog";
import { getProject } from "@/lib/admin/project-data";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled, deleteEnabled } from "@/lib/inspections/flag";
import { INSPECTION_KIND_LABEL, INSPECTION_STATUS_LABEL, inspectionKindText } from "@/lib/inspections/labels";
import { canReopenUpload, closedLabel } from "@/lib/inspections/upload-closure";
import { RequiredBladesForm } from "@/components/inspections/admin/RequiredBladesForm";
import { ReopenUploadButton } from "@/components/inspections/admin/ReopenUploadButton";
import { TH, TD } from "@/components/ui/table-classes";
import { createSessionClient } from "@/services/supabase/server";
import { createInspection } from "@/app/admin/_actions/projects";

export const metadata = { title: "Inspecciones del proyecto" };

// Las acciones de borrado de esta página heredan este límite (la plataforma lo recorta a su máximo).
export const maxDuration = 300;

type TurbineRow = {
  id: string;
  name: string;
  site_name: string | null;
  required_blades: string[];
  inspection: { id: string; status: string; closed_at: string | null } | null;
};

/** Pestaña Inspecciones del proyecto: lista, borrado por máquina y «Nueva inspección». */
export default async function ProjectInspectionsPage({ params }: { params: Promise<{ id: string }> }) {
  assertInspectionsEnabled();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const viewer = await requireStaff();
  const isAdmin = viewer.platformRole === "admin";
  const canDelete = deleteEnabled();
  const sb = await createSessionClient();
  if (!sb) notFound();

  const project = await getProject(id);
  if (!project) notFound();

  const [linked, inspections, turbinesRes] = await Promise.all([
    sb.from("project_sites").select("site_id").eq("project_id", id),
    sb
      .from("inspections")
      .select("id, kind, method, status, asset_id, deleting_at, assets(name, code), captures!captures_inspection_id_fkey(count)")
      .eq("project_id", id)
      .order("created_at"),
    sb.rpc("desktop_project_turbines", { p_project: id }),
  ]);

  // 42501: la cuenta no puede cambiar este proyecto; los controles no se muestran.
  const canEdit = !turbinesRes.error && Array.isArray(turbinesRes.data);
  const turbines = canEdit ? (turbinesRes.data as unknown as TurbineRow[]) : [];
  const closedByInspection = new Map(
    turbines.filter((t) => t.inspection?.closed_at).map((t) => [t.inspection!.id, t.inspection!.closed_at as string]),
  );

  const linkedSiteIds = (linked.data ?? []).map((l) => l.site_id);
  const { data: assets } = linkedSiteIds.length
    ? await sb.from("assets").select("id, name, kind, sites(name)").in("site_id", linkedSiteIds).order("name")
    : { data: [] };

  return (
    <section>
      <h2 className="label-caps">Inspecciones</h2>
      {inspections.error && <p className="mt-3 text-sm text-signal-critical">No fue posible cargar las inspecciones.</p>}
      {inspections.data && inspections.data.length === 0 && (
        <div className="panel mt-3 p-6 text-sm text-foreground-muted">Este proyecto aún no tiene inspecciones.</div>
      )}
      {inspections.data && inspections.data.length > 0 && (
        <ul className="panel mt-3 divide-y divide-border-subtle">
          {inspections.data.map((i) => {
            const n = i.captures[0]?.count ?? 0;
            const closedAt = closedByInspection.get(i.id);
            return (
              <li key={i.id} className="flex items-center gap-3 pr-4 hover:bg-surface-raised">
                <Link href={adminRoutes.inspection(project.id, i.id)} className="flex flex-1 items-center justify-between gap-4 px-5 py-3.5">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{i.assets?.name}</div>
                    <div className="text-xs text-foreground-subtle">{inspectionKindText(i.kind, i.method)}</div>
                  </div>
                  <div className="tabular whitespace-nowrap text-right text-xs text-foreground-muted">
                    <div>{i.deleting_at ? "Eliminación pendiente" : INSPECTION_STATUS_LABEL[i.status]}</div>
                    <div>
                      {n} {n === 1 ? "foto" : "fotos"}
                    </div>
                    {closedAt && <div>{closedLabel(closedAt)}</div>}
                  </div>
                </Link>
                {canReopenUpload({ closedAt, status: i.status, canEdit }) && <ReopenUploadButton projectId={project.id} inspectionId={i.id} turbineName={i.assets?.name ?? "la máquina"} />}
                {isAdmin && canDelete && (
                  <DeleteDialog
                    kind="asset_inspections"
                    id={i.asset_id}
                    projectId={project.id}
                    label="Eliminar todas las inspecciones de esta máquina en este proyecto"
                    pending={Boolean(i.deleting_at)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canEdit && turbines.length > 0 && (
        <div className="panel mt-3 overflow-x-auto">
          <h3 className="label-caps px-5 pt-5">Palas a inspeccionar</h3>
          <table className="mt-3 w-full text-left text-sm">
            <thead>
              <tr>
                <th className={TH}>Turbina</th>
                <th className={TH}>Parque</th>
                <th className={TH}>Palas</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {turbines.map((t) => (
                <tr key={t.id}>
                  <td className={TD}>{t.name}</td>
                  <td className={`${TD} text-foreground-muted`}>{t.site_name}</td>
                  <td className={TD}>
                    <RequiredBladesForm projectId={project.id} assetId={t.id} required={t.required_blades} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {isAdmin && assets && assets.length > 0 && (
        <div className="panel mt-3 p-5">
          <h3 className="label-caps">Nueva inspección</h3>
          <ActionForm action={createInspection} submitLabel="Crear inspección" successMessage="Inspección creada." className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-end">
            <input type="hidden" name="project_id" value={project.id} />
            <SelectField label="Activo" name="asset_id" required>
              <option value="">Elige…</option>
              {assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {a.sites?.name}
                </option>
              ))}
            </SelectField>
            <SelectField label="Tipo" name="kind" required defaultValue="wind_blade">
              {Object.entries(INSPECTION_KIND_LABEL).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </SelectField>
          </ActionForm>
        </div>
      )}
      {assets && assets.length === 0 && (
        <p className="mt-3 text-xs text-foreground-subtle">Liga un parque con activos al proyecto para crear inspecciones.</p>
      )}
    </section>
  );
}
