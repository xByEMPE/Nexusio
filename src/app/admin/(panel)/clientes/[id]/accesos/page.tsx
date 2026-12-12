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
import { invitePortalUser, removeMembership, setMemberRole } from "@/app/admin/_actions/users";

export const metadata = { title: "Accesos del cliente" };

/** Pestaña Accesos (solo admin): usuarios del portal del cliente (Gerente y Lector). Los pilotos viven en Personal. */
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
    .select("user_id, role, profiles(id, email, full_name, is_active)")
    .eq("organization_id", id)
    .in("role", PORTAL_ROLES)
    .order("created_at");
  const members = error ? null : (data ?? []);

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
                      {PORTAL_ROLES.map((r) => (
                        <option key={r} value={r}>
                          {PORTAL_ROLE_LABEL[r]}
                        </option>
                      ))}
                    </select>
                  </ActionForm>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <aside className="panel max-w-md p-5">
        <h2 className="label-caps">Invitar acceso al portal</h2>
        <p className="mt-2 text-xs text-foreground-subtle">Recibirá un correo para fijar su contraseña y podrá entrar al portal del cliente.</p>
        <ActionForm action={invitePortalUser} submitLabel="Invitar acceso al portal" successMessage="Invitación enviada." className="mt-4 flex flex-col gap-4">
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
          <SelectField label="Rol" name="member_role" required defaultValue="client_viewer">
            <option value="client_viewer">{PORTAL_ROLE_LABEL.client_viewer}</option>
            <option value="client_manager">{PORTAL_ROLE_LABEL.client_manager}</option>
          </SelectField>
        </ActionForm>
      </aside>
    </div>
  );
}
