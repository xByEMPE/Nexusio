import { notFound } from "next/navigation";
import { z } from "zod";
import { TextInput } from "@/components/assessment/fields";
import { ConfirmAction } from "@/components/admin/ConfirmAction";
import { ActionForm, SelectField } from "@/components/inspections/admin/ActionForm";
import { DeleteUserDialog } from "@/components/inspections/admin/DeleteUserDialog";
import { UserRowActions } from "@/components/inspections/admin/UserRowActions";
import { PORTAL_MEMBER_ROLES as PORTAL_ROLES, type PortalMemberRole } from "@/contracts/inspections-admin";
import { getClient } from "@/lib/admin/client-data";
import { PORTAL_ROLE_LABEL } from "@/lib/admin/labels";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { createSessionClient } from "@/services/supabase/server";
import { invitePortalUser, removeMembership, setManagerFlies, setMemberRole } from "@/app/admin/_actions/users";
import { addViewerProject, removeViewerProject } from "@/app/admin/_actions/viewers";

export const metadata = { title: "Accesos del cliente" };

/**
 * Pestaña Accesos (solo admin): usuarios del portal del cliente (Gerente y Lector). Los pilotos viven en Personal.
 * Cada Lector ve solo los proyectos en que está registrado; aquí se agregan y se quitan. El Gerente puede marcarse
 * «También vuela»: entonces aparece en Personal y se le asignan proyectos como a un piloto.
 */
export default async function ClientAccessPage({ params }: { params: Promise<{ id: string }> }) {
  assertInspectionsEnabled();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const viewer = await requireStaff();
  if (viewer.platformRole !== "admin") notFound();
  const client = await getClient(id);
  if (client.status === "not_found") notFound();
  if (client.status === "error") return <p className="text-sm text-signal-critical">No fue posible cargar el cliente.</p>;
  const org = client.data;
  const sb = await createSessionClient();
  if (!sb) return <p className="text-sm text-signal-critical">No fue posible cargar los accesos.</p>;

  const { data, error } = await sb
    .from("organization_members")
    .select("user_id, role, flies, profiles(id, email, full_name, is_active)")
    .eq("organization_id", id)
    .in("role", PORTAL_ROLES)
    .order("created_at");
  const members = error ? null : (data ?? []);
  const appOnly = org.service_mode === "app_only";

  const viewerIds = (members ?? []).filter((m) => m.role === "client_viewer").map((m) => m.user_id);
  const [projectsRes, assignmentsRes] = await Promise.all([
    sb.from("projects").select("id, name").eq("organization_id", id).order("name"),
    viewerIds.length
      ? sb
          .from("project_assignments")
          .select("project_id, user_id, projects!inner(organization_id)")
          .eq("projects.organization_id", id)
          .in("user_id", viewerIds)
      : Promise.resolve({ data: [] as { project_id: string; user_id: string }[], error: null }),
  ]);
  const projects = projectsRes.error ? null : (projectsRes.data ?? []);
  const projectName = new Map((projects ?? []).map((p) => [p.id, p.name]));
  const viewerProjects = new Map<string, string[]>();
  for (const a of assignmentsRes.error ? [] : (assignmentsRes.data ?? [])) {
    viewerProjects.set(a.user_id, [...(viewerProjects.get(a.user_id) ?? []), a.project_id]);
  }
  const viewerProjectsFailed = Boolean(projectsRes.error || assignmentsRes.error);

  return (
    <div className="flex flex-col gap-8">
      <section className="min-w-0">
        <h2 className="label-caps">Accesos al portal</h2>
        {!members && <p className="mt-3 text-sm text-signal-critical">No fue posible cargar los accesos.</p>}
        {members && members.length === 0 && (
          <div className="panel mt-3 p-6 text-sm text-foreground-muted">Este cliente aún no tiene usuarios del portal.</div>
        )}
        {members && members.length > 0 && (
          <ul className="panel mt-3 divide-y divide-border-subtle">
            {members.map((m) => {
              const p = m.profiles;
              const name = p?.full_name || p?.email || "Usuario";
              return (
                <li key={m.user_id} className="flex flex-col gap-3 px-5 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{name}</div>
                      <div className="text-xs text-foreground-subtle">
                        {p?.email} · {PORTAL_ROLE_LABEL[m.role as PortalMemberRole]} · {p?.is_active ? "activo" : "inactivo"}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {p && <UserRowActions userId={p.id} active={p.is_active} />}
                      <ConfirmAction
                        action={removeMembership}
                        fields={{ organization_id: id, user_id: m.user_id }}
                        label="Quitar del cliente"
                        title="Quitar del cliente"
                        message={`${name} deja de tener acceso al portal de ${org.name}. La cuenta no se elimina: si no tiene otro acceso, quedará en «Cuentas sin acceso» del Equipo NEXUS.`}
                        confirmLabel="Quitar del cliente"
                      />
                      {p?.email && <DeleteUserDialog userId={p.id} email={p.email} name={name} />}
                    </div>
                  </div>
                  <ActionForm action={setMemberRole} submitLabel="Guardar" successMessage="Rol actualizado." variant="secondary" inline>
                    <input type="hidden" name="organization_id" value={id} />
                    <input type="hidden" name="user_id" value={m.user_id} />
                    <span className="label-caps">Rol</span>
                    {/* `key` por rol: tras guardar, el select se vuelve a montar con el rol nuevo como valor inicial. */}
                    <select
                      key={m.role}
                      name="role"
                      aria-label={`Rol de ${name}`}
                      defaultValue={m.role}
                      className="rounded-[2px] border border-border-strong bg-background-base px-3 py-1.5 text-xs text-foreground focus:border-accent-primary focus:outline-none focus:ring-1 focus:ring-accent-primary/50"
                    >
                      {/* «Solo apps» no admite Lectores: la opción solo queda para quien ya lo es (su rol actual). */}
                      {PORTAL_ROLES.filter((r) => !appOnly || r !== "client_viewer" || m.role === r).map((r) => (
                        <option key={r} value={r}>
                          {PORTAL_ROLE_LABEL[r]}
                        </option>
                      ))}
                    </select>
                  </ActionForm>
                  {m.role === "client_manager" && (
                    <div className="flex flex-col gap-1">
                      <ActionForm action={setManagerFlies} submitLabel="Guardar" successMessage="Guardado." variant="secondary" inline>
                        <input type="hidden" name="organization_id" value={id} />
                        <input type="hidden" name="user_id" value={m.user_id} />
                        <label className="flex items-center gap-2 text-sm">
                          {/* `key` por valor: tras guardar, la casilla se vuelve a montar con el valor nuevo. */}
                          <input
                            key={String(m.flies)}
                            type="checkbox"
                            name="flies"
                            value="true"
                            defaultChecked={m.flies}
                            aria-label={`También vuela: ${name}`}
                            className="accent-accent-primary"
                          />
                          También vuela
                        </label>
                      </ActionForm>
                      <p className="text-xs text-foreground-subtle">
                        Aparece en Personal y se le asignan proyectos como a un piloto. Al quitarla, deja de estar asignado a los proyectos de este cliente.
                      </p>
                    </div>
                  )}
                  {m.role === "client_viewer" && (
                    <ViewerProjects
                      userId={m.user_id}
                      name={name}
                      failed={viewerProjectsFailed}
                      registered={viewerProjects.get(m.user_id) ?? []}
                      projects={projects ?? []}
                      projectName={projectName}
                      appOnly={appOnly}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <aside className="panel max-w-md p-5">
        <h2 className="label-caps">Invitar acceso al portal</h2>
        <p className="mt-2 text-xs text-foreground-subtle">Recibirá un correo para fijar su contraseña y podrá entrar al portal del cliente.</p>
        {/* `group`: los proyectos solo se muestran con «Lector» elegido en el rol (CSS, sin estado en el cliente). */}
        <ActionForm action={invitePortalUser} submitLabel="Invitar acceso al portal" successMessage="Invitación enviada." className="group mt-4 flex flex-col gap-4">
          <input type="hidden" name="kind" value="client" />
          <input type="hidden" name="organization_id" value={id} />
          <label className="flex flex-col gap-2">
            <span className="label-caps">Correo</span>
            <TextInput name="email" type="email" required autoComplete="off" />
          </label>
          <label className="flex flex-col gap-2">
            <span className="label-caps">Nombre completo</span>
            <TextInput name="full_name" required minLength={2} maxLength={120} autoComplete="off" />
          </label>
          {appOnly ? (
            <div className="flex flex-col gap-2">
              <SelectField label="Rol" name="member_role" required defaultValue="client_manager">
                <option value="client_manager">{PORTAL_ROLE_LABEL.client_manager}</option>
              </SelectField>
              <p className="text-xs text-foreground-subtle">Cliente «Solo apps»: no admite Lectores.</p>
            </div>
          ) : (
            <>
              <SelectField label="Rol" name="member_role" required defaultValue="client_viewer">
                <option value="client_viewer" data-viewer="">
                  {PORTAL_ROLE_LABEL.client_viewer}
                </option>
                <option value="client_manager">{PORTAL_ROLE_LABEL.client_manager}</option>
              </SelectField>
              <fieldset className="hidden flex-col gap-2 group-has-[option[data-viewer]:checked]:flex">
                <legend className="label-caps">Proyectos que verá el Lector</legend>
                {!projects && <p className="mt-2 text-xs text-signal-critical">No fue posible cargar los proyectos.</p>}
                {projects && projects.length === 0 && (
                  <p className="mt-2 text-xs text-foreground-subtle">Este cliente aún no tiene proyectos.</p>
                )}
                {projects && projects.length > 0 && (
                  <div className="mt-2 flex flex-col gap-1.5">
                    {projects.map((p) => (
                      <label key={p.id} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" name="project_ids" value={p.id} className="accent-accent-primary" />
                        <span className="truncate">{p.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            </>
          )}
        </ActionForm>
      </aside>
    </div>
  );
}

/** Proyectos de un Lector: cada uno con «Quitar», y un selector para agregar otro proyecto del cliente. */
function ViewerProjects({
  userId,
  name,
  failed,
  registered,
  projects,
  projectName,
  appOnly,
}: {
  userId: string;
  name: string;
  failed: boolean;
  registered: string[];
  projects: { id: string; name: string }[];
  projectName: Map<string, string>;
  appOnly: boolean;
}) {
  if (failed) return <p className="text-xs text-signal-critical">No fue posible cargar los proyectos del Lector.</p>;
  const others = projects.filter((p) => !registered.includes(p.id));
  return (
    <div className="flex flex-col gap-2">
      <span className="label-caps">Proyectos</span>
      {registered.length === 0 ? (
        <p className="text-xs text-foreground-subtle">Sin proyectos</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {registered.map((projectId) => {
            const projectLabel = projectName.get(projectId) ?? "Proyecto";
            return (
              <li key={projectId} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate">{projectLabel}</span>
                <ConfirmAction
                  action={removeViewerProject}
                  fields={{ project_id: projectId, user_id: userId }}
                  label="Quitar"
                  title="Quitar proyecto"
                  message={`${name} deja de ver el proyecto ${projectLabel} en el portal.`}
                  confirmLabel="Quitar"
                />
              </li>
            );
          })}
        </ul>
      )}
      {!appOnly && others.length > 0 && (
        <ActionForm action={addViewerProject} submitLabel="Agregar" successMessage="Proyecto agregado." variant="secondary" inline>
          <input type="hidden" name="user_id" value={userId} />
          <select
            name="project_id"
            required
            aria-label={`Agregar proyecto a ${name}`}
            defaultValue=""
            className="rounded-[2px] border border-border-strong bg-background-base px-3 py-1.5 text-xs text-foreground focus:border-accent-primary focus:outline-none focus:ring-1 focus:ring-accent-primary/50"
          >
            <option value="" disabled>
              Agregar proyecto
            </option>
            {others.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </ActionForm>
      )}
    </div>
  );
}
