import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { TextInput } from "@/components/assessment/fields";
import { ActionForm, SelectField } from "@/components/inspections/admin/ActionForm";
import { DeleteUserDialog } from "@/components/inspections/admin/DeleteUserDialog";
import { ResendAccess, ToggleActive } from "@/components/inspections/admin/UserRowActions";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { createSessionClient } from "@/services/supabase/server";
import { inviteUser } from "@/app/admin/_actions/users";

export const metadata = { title: "Equipo NEXUS" };

const PLATFORM_LABEL = { admin: "Administrador", technician: "Técnico", service: "Servicio" } as const;

export default async function TeamPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  assertInspectionsEnabled();
  const viewer = await requireStaff();
  // Equipo NEXUS es solo de admin: el técnico no la ve en el menú y aquí recibe 404.
  if (viewer.platformRole !== "admin") notFound();
  const sb = await createSessionClient();
  const sp = await searchParams;

  // Solo personal interno. Las membresías se leen únicamente para saber qué cuentas quedaron «sin acceso»;
  // los usuarios de cada cliente se gestionan en las pestañas Personal y Accesos de su ficha.
  const [staff, members, loose] = sb
    ? await Promise.all([
        sb.from("profiles").select("id, email, full_name, platform_role, is_active").not("platform_role", "is", null).order("email"),
        sb.from("organization_members").select("user_id"),
        // Cuentas sin rol de plataforma (las que además no tienen membresías son las «sin acceso»)
        sb.from("profiles").select("id, email, full_name, is_active").is("platform_role", null).order("email"),
      ])
    : [null, null, null];

  const failed = !sb || staff?.error || members?.error || loose?.error;
  const withMembership = new Set((members?.data ?? []).map((m) => m.user_id));
  const orphans = (loose?.data ?? []).filter((p) => !withMembership.has(p.id));
  const reuseParam = z.uuid().safeParse(Array.isArray(sp.reutilizar) ? sp.reutilizar[0] : sp.reutilizar);
  const reuse = reuseParam.success ? orphans.find((o) => o.id === reuseParam.data) : undefined;

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_22rem]">
      <section className="min-w-0">
        <h1 className="text-2xl font-medium">Equipo NEXUS</h1>
        {failed && <p className="mt-4 text-sm text-signal-critical">No fue posible cargar los usuarios.</p>}

        <h2 className="label-caps mt-6">Personal</h2>
        <ul className="panel mt-3 divide-y divide-border-subtle">
          {(staff?.data ?? []).map((u) => (
            <li key={u.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <div className="min-w-0">
                <div className="truncate font-medium">{u.full_name || u.email}</div>
                <div className="text-xs text-foreground-subtle">
                  {u.email} · {u.platform_role ? PLATFORM_LABEL[u.platform_role] : ""} · {u.is_active ? "activo" : "inactivo"}
                </div>
              </div>
              {u.id !== viewer.user.id && (
                <div className="flex flex-wrap items-center gap-2">
                  {u.is_active && <ResendAccess userId={u.id} />}
                  <ToggleActive userId={u.id} active={u.is_active} />
                  {u.email && <DeleteUserDialog userId={u.id} email={u.email} name={u.full_name || u.email} />}
                </div>
              )}
            </li>
          ))}
        </ul>

        <h2 className="label-caps mt-8">Cuentas sin acceso</h2>
        <p className="mt-2 max-w-2xl text-xs text-foreground-subtle">
          Cuentas que existen pero no tienen rol de plataforma ni cliente (por ejemplo, tras «Quitar del cliente»). Su
          correo sigue ocupado: elimínalas para liberarlo o reutilízalas para darles acceso de nuevo.
        </p>
        {orphans.length === 0 ? (
          <div className="panel mt-3 p-6 text-sm text-foreground-muted">No hay cuentas sin acceso.</div>
        ) : (
          <ul className="panel mt-3 divide-y divide-border-subtle">
            {orphans.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0">
                  <div className="truncate font-medium">{o.full_name || o.email || "Cuenta sin nombre"}</div>
                  <div className="text-xs text-foreground-subtle">
                    {o.email} · sin acceso · {o.is_active ? "activa" : "inactiva"}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`${adminRoutes.team}?reutilizar=${o.id}#invitar`}
                    className="rounded-[2px] border border-border-strong px-3 py-1.5 text-xs hover:border-foreground/70 hover:bg-surface-raised"
                  >
                    Reutilizar
                  </Link>
                  {o.email && <DeleteUserDialog userId={o.id} email={o.email} name={o.full_name || o.email} />}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <aside id="invitar" className="panel h-fit p-5">
        <h2 className="label-caps">Invitar usuario</h2>
        <p className="mt-2 text-xs text-foreground-subtle">Recibirá un correo para fijar su contraseña.</p>
        <p className="mt-2 text-xs text-foreground-subtle">Para invitar a alguien de un cliente, entra a su página en Clientes.</p>
        {reuse && (
          <p role="status" className="mt-3 text-xs text-foreground-muted">
            Reutilizando una cuenta sin acceso: elige su rol y envía. Se le asignará el acceso y se reenviará el enlace.
          </p>
        )}
        <ActionForm key={reuse?.id ?? "nuevo"} action={inviteUser} submitLabel="Enviar invitación" successMessage="Invitación enviada." className="mt-4 flex flex-col gap-4">
          <input type="hidden" name="kind" value="staff" />
          <label className="flex flex-col gap-2">
            <span className="label-caps">Correo</span>
            <TextInput name="email" type="email" required autoComplete="off" defaultValue={reuse?.email ?? undefined} />
          </label>
          <label className="flex flex-col gap-2">
            <span className="label-caps">Nombre completo</span>
            <TextInput name="full_name" required minLength={2} maxLength={120} autoComplete="off" defaultValue={reuse?.full_name ?? undefined} />
          </label>
          <SelectField label="Rol de plataforma" name="platform_role" required>
            <option value="technician">Técnico</option>
            <option value="admin">Administrador</option>
            <option value="service">Servicio</option>
          </SelectField>
        </ActionForm>
      </aside>
    </div>
  );
}
