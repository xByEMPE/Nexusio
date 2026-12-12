import { adminRoutes } from "@/lib/admin/routes";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { TextInput } from "@/components/assessment/fields";
import { ActionForm, SelectField } from "@/components/inspections/admin/ActionForm";
import { DeleteUserDialog } from "@/components/inspections/admin/DeleteUserDialog";
import { getClient, getClientOverview } from "@/lib/admin/client-data";
import { SERVICE_MODE_LABEL, formatFlightTime } from "@/lib/admin/labels";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { createSessionClient } from "@/services/supabase/server";
import { renameOrganization, setServiceMode } from "@/app/admin/_actions/organizations";
import { removeMembership } from "@/app/admin/_actions/users";

export const metadata = { title: "Cliente" };

const ROLE_LABEL = { client_manager: "Gerente", client_viewer: "Lector", client_pilot: "Piloto (app de vuelo)" } as const;
const RECENT = 5;

/** Pestaña Resumen del cliente. Admin: tarjetas de la RPC, edición y miembros. Técnico: solo sus proyectos. */
export default async function ClientSummaryPage({ params }: { params: Promise<{ id: string }> }) {
  assertInspectionsEnabled();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const viewer = await requireStaff();
  const isAdmin = viewer.platformRole === "admin";
  const org = await getClient(id);
  if (!org) notFound();

  if (!isAdmin) return <TechnicianSummary id={id} />;

  const overview = await getClientOverview(id);
  if (overview.status === "not_found") notFound();
  const sb = await createSessionClient();
  const members = sb
    ? (
        await sb
          .from("organization_members")
          .select("user_id, role, profiles(id, email, full_name, is_active)")
          .eq("organization_id", id)
          .order("created_at")
      ).data
    : null;

  return (
    <div className="flex flex-col gap-8">
      {overview.status === "error" && <p className="text-sm text-signal-critical">No fue posible cargar el resumen del cliente.</p>}
      {overview.status === "ok" && (
        <>
          <section className="grid gap-3 sm:grid-cols-3">
            <Card label="Créditos disponibles" value={String(overview.data.totals.available_active)} />
            <Card
              label="Pilotos · horas"
              value={`${overview.data.totals.pilots} · ${formatFlightTime(overview.data.totals.client_flight_seconds)}`}
            />
            <Card label="Controles activos" value={String(overview.data.totals.active_controllers)} />
          </section>

          <section>
            <h2 className="label-caps">Proyectos recientes</h2>
            {overview.data.projects.length === 0 ? (
              <div className="panel mt-3 p-6 text-sm text-foreground-muted">Este cliente aún no tiene proyectos.</div>
            ) : (
              <ul className="panel mt-3 divide-y divide-border-subtle">
                {overview.data.projects.slice(0, RECENT).map((p) => (
                  <li key={p.project_id}>
                    <Link href={adminRoutes.project(p.project_id)} className="flex items-center justify-between gap-4 px-5 py-3.5 hover:bg-surface-raised">
                      <span className="truncate font-medium">{p.name}</span>
                      <span className="tabular whitespace-nowrap text-xs text-foreground-muted">
                        {p.license ? `${p.confirmed} / ${p.contracted}` : "Sin licencia"}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      <section className="panel p-5">
        <h2 className="label-caps">Datos del cliente</h2>
        <ActionForm action={renameOrganization} submitLabel="Guardar" successMessage="Nombre actualizado." className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-end">
          <input type="hidden" name="id" value={org.id} />
          <label className="flex flex-1 flex-col gap-2">
            <span className="label-caps">Nombre</span>
            <TextInput name="name" required minLength={2} maxLength={120} defaultValue={org.name} />
          </label>
        </ActionForm>
        <ActionForm action={setServiceMode} submitLabel="Guardar" successMessage="Tipo de contrato actualizado." className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-end">
          <input type="hidden" name="id" value={org.id} />
          <div className="flex-1">
            <SelectField label="Tipo de contrato" name="service_mode" required defaultValue={org.service_mode}>
              {Object.entries(SERVICE_MODE_LABEL).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </SelectField>
          </div>
        </ActionForm>
      </section>

      {/* Temporal: los miembros pasan a Personal y Accesos (tareas 6 y 7). */}
      <section>
        <h2 className="label-caps">Miembros</h2>
        {(!members || members.length === 0) && (
          <div className="panel mt-3 p-6 text-sm text-foreground-muted">Este cliente aún no tiene miembros. Invítalos desde Equipo NEXUS.</div>
        )}
        {members && members.length > 0 && (
          <ul className="panel mt-3 divide-y divide-border-subtle">
            {members.map((m) => (
              <li key={m.user_id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0">
                  <div className="truncate font-medium">{m.profiles?.full_name || m.profiles?.email}</div>
                  <div className="text-xs text-foreground-subtle">
                    {m.profiles?.email} · {ROLE_LABEL[m.role]}
                    {m.profiles && !m.profiles.is_active && " · inactivo"}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <ActionForm action={removeMembership} submitLabel="Quitar del cliente" successMessage="Miembro quitado." variant="secondary" inline>
                    <input type="hidden" name="organization_id" value={org.id} />
                    <input type="hidden" name="user_id" value={m.user_id} />
                  </ActionForm>
                  {m.profiles?.email && <DeleteUserDialog userId={m.user_id} email={m.profiles.email} name={m.profiles.full_name || m.profiles.email} />}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Card({ label, value }: { label: string; value: string }) {
  return (
    <div className="panel p-5">
      <div className="label-caps">{label}</div>
      <div className="tabular mt-2 text-xl font-medium">{value}</div>
    </div>
  );
}

/** Técnico: sin RPC de admin; solo los proyectos del cliente que la RLS le deja ver. */
async function TechnicianSummary({ id }: { id: string }) {
  const sb = await createSessionClient();
  const { data, error } = sb
    ? await sb.from("projects").select("id, name").eq("organization_id", id).order("created_at", { ascending: false }).limit(RECENT)
    : { data: null, error: { message: "sin cliente" } };
  return (
    <section>
      <h2 className="label-caps">Proyectos recientes</h2>
      {error && <p className="mt-3 text-sm text-signal-critical">No fue posible cargar los proyectos.</p>}
      {data && data.length === 0 && <div className="panel mt-3 p-6 text-sm text-foreground-muted">No tienes proyectos asignados de este cliente.</div>}
      {data && data.length > 0 && (
        <ul className="panel mt-3 divide-y divide-border-subtle">
          {data.map((p) => (
            <li key={p.id}>
              <Link href={adminRoutes.project(p.id)} className="block px-5 py-3.5 font-medium hover:bg-surface-raised">
                {p.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
