import { notFound } from "next/navigation";
import { z } from "zod";
import { ActionForm, SelectField } from "@/components/inspections/admin/ActionForm";
import { getProject } from "@/lib/admin/project-data";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { assignableUsers, assignedPersonLabel, withoutViewers } from "@/lib/inspections/assignable";
import { createSessionClient } from "@/services/supabase/server";
import { assignUser, unassignUser } from "@/app/admin/_actions/projects";
import { resendAccess } from "@/app/admin/_actions/users";

export const metadata = { title: "Pilotos asignados" };

// La cabecera (layout) muestra «Eliminar proyecto» en esta pestaña: sus acciones heredan este límite.
export const maxDuration = 300;

const PLATFORM_LABEL = { admin: "Administrador", technician: "Técnico", service: "Servicio" } as const;
const PILOT_LABEL = "Piloto (app de vuelo)";
const MANAGER_LABEL = "Gerente";

function personLabel(platformRole: keyof typeof PLATFORM_LABEL | null, memberRole: string | null): string {
  const kind = assignedPersonLabel(platformRole, memberRole);
  return kind === "platform" && platformRole ? PLATFORM_LABEL[platformRole] : kind === "manager" ? MANAGER_LABEL : PILOT_LABEL;
}

/** Pestaña Pilotos asignados: personal de NEXUS y pilotos del cliente (con su Gerente si también vuela) asignados al proyecto. */
export default async function ProjectPilotsPage({ params }: { params: Promise<{ id: string }> }) {
  assertInspectionsEnabled();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const viewer = await requireStaff();
  const isAdmin = viewer.platformRole === "admin";
  const sb = await createSessionClient();
  if (!sb) notFound();

  const project = await getProject(id);
  if (!project) notFound();

  // Los Lectores registrados en el proyecto también son filas de `project_assignments`: se quitan de esta lista
  // (se gestionan en «Quién ve este proyecto», en Resumen). Solo el admin lee `organization_members`; el resto
  // del personal solo ve su propia asignación, así que nunca recibe filas de Lectores.
  const [assignedRes, staff, orgPilots, orgMembers] = await Promise.all([
    sb.from("project_assignments").select("user_id, profiles!project_assignments_user_id_fkey(email, full_name, platform_role)").eq("project_id", id),
    isAdmin
      ? sb.from("profiles").select("id, email, full_name, platform_role").in("platform_role", ["technician", "service"]).eq("is_active", true).order("email")
      : null,
    isAdmin
      ? sb
          .from("organization_members")
          .select("user_id, role, profiles!organization_members_user_id_fkey!inner(id, email, full_name, is_active)")
          .eq("organization_id", project.organization_id)
          // Vuelan por el cliente sus pilotos y su Gerente marcado «También vuela» (`isClientFlyer`).
          .or("role.eq.client_pilot,and(role.eq.client_manager,flies.is.true)")
          .eq("profiles.is_active", true)
      : null,
    isAdmin
      ? sb.from("organization_members").select("user_id, role").eq("organization_id", project.organization_id)
      : null,
  ]);

  // Si no se pudo saber quién es Lector, no se muestra una lista que podría incluirlos.
  const viewersFailed = Boolean(orgMembers?.error);
  const members = orgMembers?.data ?? [];
  // Todos los miembros (también desactivados): la etiqueta de cada asignado sale de su membresía.
  const roleByUser = new Map(members.map((m) => [m.user_id, m.role]));
  const assigned = {
    data: assignedRes.data && !viewersFailed ? withoutViewers(assignedRes.data, members.filter((m) => m.role === "client_viewer").map((m) => m.user_id)) : null,
    error: assignedRes.error ?? orgMembers?.error ?? null,
  };

  const assignedSet = new Set((assigned.data ?? []).map((a) => a.user_id));
  const pilots = (orgPilots?.data ?? []).flatMap((m) =>
    m.profiles ? [{ id: m.profiles.id, email: m.profiles.email ?? "", full_name: m.profiles.full_name, is_manager: m.role === "client_manager" }] : [],
  );
  const availableStaff = assignableUsers((staff?.data ?? []).map((u) => ({ ...u, email: u.email ?? "" })), pilots, assignedSet);

  return (
    <section>
      <h2 className="label-caps">Pilotos asignados</h2>
      {assigned.error && <p className="mt-3 text-sm text-signal-critical">No fue posible cargar las asignaciones.</p>}
      {assigned.data && assigned.data.length === 0 && <div className="panel mt-3 p-6 text-sm text-foreground-muted">Nadie asignado todavía.</div>}
      {assigned.data && assigned.data.length > 0 && (
        <ul className="panel mt-3 divide-y divide-border-subtle">
          {assigned.data.map((a) => (
            <li key={a.user_id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <div className="truncate font-medium">{a.profiles?.full_name || a.profiles?.email}</div>
                <div className="text-xs text-foreground-subtle">
                  {a.profiles?.email}
                  {` · ${personLabel(a.profiles?.platform_role ?? null, roleByUser.get(a.user_id) ?? null)}`}
                </div>
              </div>
              {isAdmin && (
                <div className="flex flex-wrap items-center gap-2">
                  <ActionForm action={resendAccess} submitLabel="Reenviar acceso" variant="secondary" inline>
                    <input type="hidden" name="user_id" value={a.user_id} />
                  </ActionForm>
                  <ActionForm action={unassignUser} submitLabel="Quitar" successMessage="Asignación quitada." variant="secondary" inline>
                    <input type="hidden" name="project_id" value={project.id} />
                    <input type="hidden" name="user_id" value={a.user_id} />
                  </ActionForm>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {isAdmin && availableStaff.length > 0 && (
        <div className="panel mt-3 p-5">
          <ActionForm action={assignUser} submitLabel="Asignar" successMessage="Persona asignada." className="flex flex-col gap-4 sm:flex-row sm:items-end">
            <input type="hidden" name="project_id" value={project.id} />
            <SelectField label="Personal o piloto" name="user_id" required>
              <option value="">Elige…</option>
              {availableStaff.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.full_name || u.email} · {u.kind === "staff" ? (u.platform_role ? PLATFORM_LABEL[u.platform_role] : "") : u.kind === "client_manager" ? MANAGER_LABEL : PILOT_LABEL}
                </option>
              ))}
            </SelectField>
          </ActionForm>
        </div>
      )}
    </section>
  );
}
