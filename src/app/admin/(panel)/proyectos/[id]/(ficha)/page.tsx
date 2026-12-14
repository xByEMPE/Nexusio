import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { ConfirmAction } from "@/components/admin/ConfirmAction";
import { ActionForm, SelectField } from "@/components/inspections/admin/ActionForm";
import { ParkMapLoader } from "@/components/inspections/map/ParkMapLoader";
import { ProjectFields } from "@/components/inspections/admin/ProjectFields";
import { getClient } from "@/lib/admin/client-data";
import { getProject } from "@/lib/admin/project-data";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { catalogOrgSlug } from "@/lib/inspections/catalog";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { formatContacts } from "@/lib/inspections/form";
import { loadProjectMap } from "@/services/inspections/map-data";
import { loadDroneOptions } from "@/services/reports/drone-options";
import { createSessionClient } from "@/services/supabase/server";
import { linkProjectSite, unlinkProjectSite, upsertProject } from "@/app/admin/_actions/projects";
import { addViewerProject, removeViewerProject } from "@/app/admin/_actions/viewers";

/** Título con el nombre del proyecto (misma consulta memorizada que la cabecera); «Proyecto» si no se ve. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = z.uuid().safeParse(id).success ? await getProject(id) : null;
  return { title: project?.name ?? "Proyecto" };
}

// La cabecera (layout) muestra «Eliminar proyecto» en esta pestaña: sus acciones heredan este límite.
export const maxDuration = 300;

/** Pestaña Resumen del proyecto: edición y contactos, quién lo ve en el portal (admin), mapa y parques ligados. */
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

  const [linked, linkable, mapTurbines, audience, droneOptions] = await Promise.all([
    sb.from("project_sites").select("site_id, sites(id, name)").eq("project_id", id),
    isAdmin ? loadLinkableSites(sb, project.organization_id) : null,
    loadProjectMap(sb, id, "admin"),
    isAdmin ? loadAudience(sb, project.id, project.organization_id) : null,
    isAdmin ? loadDroneOptions() : [],
  ]);

  const linkedSet = new Set((linked.data ?? []).map((l) => l.site_id));
  const notLinked = (s: { id: string }) => !linkedSet.has(s.id);
  const catalogSites = (linkable?.catalog ?? []).filter(notLinked);
  const clientSites = (linkable?.client ?? []).filter(notLinked);
  const availableCount = catalogSites.length + clientSites.length;

  return (
    <div>
      {isAdmin && (
        <details className="panel max-w-4xl p-5">
          <summary className="label-caps cursor-pointer">Editar proyecto y contactos</summary>
          <ActionForm action={upsertProject} submitLabel="Guardar" successMessage="Proyecto actualizado." className="mt-4 flex flex-col gap-4">
            <input type="hidden" name="id" value={project.id} />
            <ProjectFields
              organizationId={project.organization_id}
              droneOptions={droneOptions}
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

      {audience && <ProjectAudience projectId={project.id} projectName={project.name} audience={audience} />}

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
        {isAdmin && linkable?.error && <p className="mt-3 text-sm text-signal-critical">No fue posible cargar los parques para ligar.</p>}
        {isAdmin && availableCount > 0 && (
          <div className="panel mt-3 p-5">
            <ActionForm action={linkProjectSite} submitLabel="Ligar parque" successMessage="Parque ligado." className="flex flex-col gap-4 sm:flex-row sm:items-end">
              <input type="hidden" name="project_id" value={project.id} />
              <SelectField label="Parque" name="site_id" required>
                <option value="">Elige…</option>
                {catalogSites.length > 0 && (
                  <optgroup label="Catálogo NEXUS">
                    {catalogSites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {siteOptionLabel(s)}
                      </option>
                    ))}
                  </optgroup>
                )}
                {clientSites.length > 0 && (
                  <optgroup label="Parques del cliente (anteriores)">
                    {clientSites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {siteOptionLabel(s)}
                      </option>
                    ))}
                  </optgroup>
                )}
              </SelectField>
            </ActionForm>
          </div>
        )}
      </section>
    </div>
  );
}

type SessionClient = NonNullable<Awaited<ReturnType<typeof createSessionClient>>>;
type LinkableSite = { id: string; name: string; state: string | null; city: string | null };

/** «Nombre · Municipio, Estado»: distingue parques homónimos del catálogo. */
function siteOptionLabel(s: LinkableSite): string {
  const place = [s.city, s.state].filter(Boolean).join(", ");
  return place ? `${s.name} · ${place}` : s.name;
}

/**
 * Parques que se pueden ligar al proyecto, con la misma regla que `guard_project_site`: los del catálogo NEXUS y los
 * (anteriores) del propio cliente. Solo admin.
 */
async function loadLinkableSites(
  sb: SessionClient,
  orgId: string,
): Promise<{ catalog: LinkableSite[]; client: LinkableSite[]; error: boolean }> {
  const { data: catOrg, error: catError } = await sb.from("organizations").select("id").eq("slug", catalogOrgSlug()).maybeSingle();
  const catalogId = catOrg?.id ?? null;
  const orgIds = catalogId && catalogId !== orgId ? [catalogId, orgId] : [orgId];
  const { data, error } = await sb.from("sites").select("id, name, organization_id, state, city").in("organization_id", orgIds).order("name");
  const rows = data ?? [];
  return {
    catalog: rows.filter((s) => s.organization_id === catalogId),
    client: rows.filter((s) => s.organization_id !== catalogId),
    error: Boolean(catError || error),
  };
}
type Person = { id: string; name: string; active: boolean };
type Audience =
  | { status: "error" }
  | { status: "app_only" }
  | { status: "ok"; managers: Person[]; registered: Person[]; available: Person[] };

/**
 * Gerentes y Lectores del cliente, y cuáles Lectores están registrados en este proyecto. Solo admin: solo el admin
 * lee `organization_members` y todas las filas de `project_assignments`.
 */
async function loadAudience(sb: SessionClient, projectId: string, orgId: string): Promise<Audience> {
  const client = await getClient(orgId);
  if (client.status !== "ok") return { status: "error" };
  if (client.data.service_mode === "app_only") return { status: "app_only" };

  const { data: members, error } = await sb
    .from("organization_members")
    .select("user_id, role, profiles(email, full_name, is_active)")
    .eq("organization_id", orgId)
    .in("role", ["client_manager", "client_viewer"])
    .order("created_at");
  if (error) return { status: "error" };
  const person = (m: (typeof members)[number]): Person => ({
    id: m.user_id,
    name: m.profiles?.full_name || m.profiles?.email || "Usuario",
    active: m.profiles?.is_active ?? false,
  });
  const viewers = members.filter((m) => m.role === "client_viewer").map(person);

  let registeredIds = new Set<string>();
  if (viewers.length) {
    const { data: rows, error: rowsError } = await sb
      .from("project_assignments")
      .select("user_id")
      .eq("project_id", projectId)
      .in("user_id", viewers.map((v) => v.id));
    if (rowsError) return { status: "error" };
    registeredIds = new Set(rows.map((r) => r.user_id));
  }
  return {
    status: "ok",
    managers: members.filter((m) => m.role === "client_manager").map(person),
    registered: viewers.filter((v) => registeredIds.has(v.id)),
    // Un Lector inactivo no se ofrece para agregar: no vería el proyecto.
    available: viewers.filter((v) => !registeredIds.has(v.id) && v.active),
  };
}

/** Marca «inactivo» (misma palabra que en Accesos del cliente) junto al nombre de una cuenta desactivada. */
function Inactive({ active }: { active: boolean }) {
  return active ? null : <span className="text-xs text-foreground-subtle"> · inactivo</span>;
}

/** «Quién ve este proyecto»: Gerentes (solo lectura) y Lectores registrados, con «Quitar» y «Agregar Lector». */
function ProjectAudience({ projectId, projectName, audience }: { projectId: string; projectName: string; audience: Audience }) {
  return (
    <section className="mt-8 max-w-4xl">
      <h2 className="label-caps">Quién ve este proyecto</h2>
      {audience.status === "error" && <p className="mt-3 text-sm text-signal-critical">No fue posible cargar quién ve este proyecto.</p>}
      {audience.status === "app_only" && (
        <div className="panel mt-3 p-6 text-sm text-foreground-muted">Cliente «Solo apps»: nadie del cliente ve este proyecto en el portal.</div>
      )}
      {audience.status === "ok" && (
        <div className="panel mt-3 flex flex-col gap-5 p-5">
          <div className="flex flex-col gap-2">
            <span className="label-caps">Gerentes</span>
            {audience.managers.length === 0 ? (
              <p className="text-xs text-foreground-subtle">Este cliente no tiene Gerentes.</p>
            ) : (
              <ul className="flex flex-col gap-1.5 text-sm">
                {audience.managers.map((m) => (
                  <li key={m.id} className="truncate">
                    {m.name}
                    <Inactive active={m.active} />
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <span className="label-caps">Lectores</span>
            {audience.registered.length === 0 ? (
              <p className="text-xs text-foreground-subtle">Ningún Lector registrado.</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {audience.registered.map((v) => (
                  <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate">
                      {v.name}
                      <Inactive active={v.active} />
                    </span>
                    <ConfirmAction
                      action={removeViewerProject}
                      fields={{ project_id: projectId, user_id: v.id }}
                      label="Quitar"
                      title="Quitar Lector"
                      message={`${v.name} deja de ver el proyecto ${projectName} en el portal.`}
                      confirmLabel="Quitar"
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
          {audience.available.length === 0 && (
            <p className="text-xs text-foreground-subtle">
              {audience.registered.length === 0
                ? "Este cliente no tiene Lectores. Invítalos en Accesos del cliente."
                : "Todos los Lectores del cliente ya ven este proyecto."}
            </p>
          )}
          {audience.available.length > 0 && (
            <ActionForm action={addViewerProject} submitLabel="Agregar" successMessage="Lector agregado." className="flex flex-col gap-4 sm:flex-row sm:items-end">
              <input type="hidden" name="project_id" value={projectId} />
              <SelectField label="Agregar Lector" name="user_id" required>
                <option value="">Elige…</option>
                {audience.available.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </SelectField>
            </ActionForm>
          )}
        </div>
      )}
    </section>
  );
}
