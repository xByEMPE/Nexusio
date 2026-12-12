import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { ActionForm, SelectField } from "@/components/inspections/admin/ActionForm";
import { ParkMapLoader } from "@/components/inspections/map/ParkMapLoader";
import { ProjectFields } from "@/components/inspections/admin/ProjectFields";
import { getProject } from "@/lib/admin/project-data";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { formatContacts } from "@/lib/inspections/form";
import { loadProjectMap } from "@/services/inspections/map-data";
import { createSessionClient } from "@/services/supabase/server";
import { linkProjectSite, unlinkProjectSite, upsertProject } from "@/app/admin/_actions/projects";

/** Título con el nombre del proyecto (misma consulta memorizada que la cabecera); «Proyecto» si no se ve. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = z.uuid().safeParse(id).success ? await getProject(id) : null;
  return { title: project?.name ?? "Proyecto" };
}

// La cabecera (layout) muestra «Eliminar proyecto» en esta pestaña: sus acciones heredan este límite.
export const maxDuration = 300;

/** Pestaña Resumen del proyecto: edición y contactos, mapa y parques ligados. */
export default async function ProjectSummaryPage({ params }: { params: Promise<{ id: string }> }) {
  assertInspectionsEnabled();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const viewer = await requireStaff();
  const isAdmin = viewer.platformRole === "admin";
  const sb = await createSessionClient();
  if (!sb) notFound();

  const project = await getProject(id);
  if (!project) notFound();

  const [linked, orgSites, mapTurbines] = await Promise.all([
    sb.from("project_sites").select("site_id, sites(id, name)").eq("project_id", id),
    isAdmin ? sb.from("sites").select("id, name").eq("organization_id", project.organization_id).order("name") : null,
    loadProjectMap(sb, id, "admin"),
  ]);

  const linkedSet = new Set((linked.data ?? []).map((l) => l.site_id));
  const availableSites = (orgSites?.data ?? []).filter((s) => !linkedSet.has(s.id));

  return (
    <div>
      {isAdmin && (
        <details className="panel max-w-4xl p-5">
          <summary className="label-caps cursor-pointer">Editar proyecto y contactos</summary>
          <ActionForm action={upsertProject} submitLabel="Guardar" successMessage="Proyecto actualizado." className="mt-4 flex flex-col gap-4">
            <input type="hidden" name="id" value={project.id} />
            <ProjectFields
              organizationId={project.organization_id}
              defaults={{
                name: project.name,
                code: project.code,
                status: project.status,
                start_date: project.start_date,
                end_date: project.end_date,
                contacts: formatContacts(project.contacts),
                default_pilot_name: project.default_pilot_name,
                default_assistant_name: project.default_assistant_name,
                default_drone_model: project.default_drone_model,
              }}
            />
          </ActionForm>
        </details>
      )}

      {!isAdmin && Array.isArray(project.contacts) && project.contacts.length > 0 && (
        <section>
          <h2 className="label-caps">Contactos</h2>
          <pre className="panel mt-3 whitespace-pre-wrap p-5 text-xs text-foreground-muted">{formatContacts(project.contacts)}</pre>
        </section>
      )}

      {mapTurbines.length > 0 && (
        <section className="mt-8">
          <h2 className="label-caps mb-3">Mapa</h2>
          <ParkMapLoader turbines={mapTurbines} />
        </section>
      )}

      <section className="mt-8">
        <h2 className="label-caps">Parques ligados</h2>
        {linked.data && linked.data.length === 0 && <div className="panel mt-3 p-6 text-sm text-foreground-muted">No hay parques ligados.</div>}
        {linked.data && linked.data.length > 0 && (
          <ul className="panel mt-3 divide-y divide-border-subtle">
            {linked.data.map((l) => (
              <li key={l.site_id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <Link href={adminRoutes.park(l.site_id)} className="font-medium hover:underline">
                  {l.sites?.name}
                </Link>
                {isAdmin && (
                  <ActionForm action={unlinkProjectSite} submitLabel="Quitar" successMessage="Parque quitado." variant="secondary" inline>
                    <input type="hidden" name="project_id" value={project.id} />
                    <input type="hidden" name="site_id" value={l.site_id} />
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        )}
        {isAdmin && availableSites.length > 0 && (
          <div className="panel mt-3 p-5">
            <ActionForm action={linkProjectSite} submitLabel="Ligar parque" successMessage="Parque ligado." className="flex flex-col gap-4 sm:flex-row sm:items-end">
              <input type="hidden" name="project_id" value={project.id} />
              <SelectField label="Parque" name="site_id" required>
                <option value="">Elige…</option>
                {availableSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </SelectField>
            </ActionForm>
          </div>
        )}
      </section>
    </div>
  );
}
