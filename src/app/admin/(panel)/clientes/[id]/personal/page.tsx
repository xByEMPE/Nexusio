import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { TextInput } from "@/components/assessment/fields";
import { ConfirmAction } from "@/components/admin/ConfirmAction";
import { ActionForm } from "@/components/inspections/admin/ActionForm";
import { UserRowActions } from "@/components/inspections/admin/UserRowActions";
import { getClient, getClientPilots } from "@/lib/admin/client-data";
import { formatFlightTime } from "@/lib/admin/labels";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { appPresenceLabel } from "@/lib/inspections/app-presence";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { setPilotLicenseNumber } from "@/app/admin/_actions/pilots";
import { inviteUser, removeMembership } from "@/app/admin/_actions/users";

export const metadata = { title: "Personal del cliente" };

/**
 * Pestaña Personal (solo admin): pilotos del cliente (y su Gerente si también vuela) con su número de licencia,
 * horas de vuelo, proyectos y último uso de la app.
 */
export default async function ClientStaffPage({ params }: { params: Promise<{ id: string }> }) {
  assertInspectionsEnabled();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const viewer = await requireStaff();
  if (viewer.platformRole !== "admin") notFound();
  const client = await getClient(id);
  if (client.status === "not_found") notFound();
  if (client.status === "error") return <p className="text-sm text-signal-critical">No fue posible cargar el cliente.</p>;
  const org = client.data;
  const pilots = await getClientPilots(id);
  const now = new Date();

  return (
    <div className="flex flex-col gap-8">
      <section className="min-w-0">
        <h2 className="label-caps">Pilotos</h2>
        {!pilots && <p className="mt-3 text-sm text-signal-critical">No fue posible cargar el personal.</p>}
        {pilots && pilots.length === 0 && <div className="panel mt-3 p-6 text-sm text-foreground-muted">Este cliente aún no tiene pilotos.</div>}
        {pilots && pilots.length > 0 && (
          <ul className="panel mt-3 divide-y divide-border-subtle">
            {pilots.map((p) => {
              const name = p.full_name || p.email || "Piloto";
              return (
                <li key={p.user_id} className="flex flex-col gap-3 px-5 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate font-medium">
                        {name}
                        {p.is_manager && <span className="label-caps ml-2 text-foreground-subtle">Gerente</span>}
                      </div>
                      <div className="text-xs text-foreground-subtle">
                        {p.email} · {p.is_active ? "activo" : "inactivo"} · <span className="tabular">{formatFlightTime(p.flight_seconds)}</span> de vuelo
                      </div>
                      <div className="mt-1 text-xs text-foreground-subtle">App: {appPresenceLabel(p, now)}</div>
                      <div className="mt-1 text-xs text-foreground-subtle">
                        {p.projects.length === 0 ? (
                          "Sin proyectos asignados"
                        ) : (
                          <>
                            Proyectos:{" "}
                            {p.projects.map((pj, i) => (
                              <span key={pj.id}>
                                {i > 0 && ", "}
                                <Link href={adminRoutes.project(pj.id, "pilotos")} className="text-foreground-muted hover:text-foreground">
                                  {pj.name}
                                </Link>
                              </span>
                            ))}
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <UserRowActions userId={p.user_id} active={p.is_active} />
                      {/* El Gerente que vuela se gestiona en Accesos: quitarlo del cliente aquí le quitaría también el portal. */}
                      {p.is_manager ? (
                        <Link href={adminRoutes.client(id, "accesos")} className="text-xs text-foreground-muted hover:text-foreground">
                          «También vuela» se cambia en Accesos
                        </Link>
                      ) : (
                        <ConfirmAction
                          action={removeMembership}
                          fields={{ organization_id: id, user_id: p.user_id }}
                          label="Quitar del cliente"
                          title="Quitar del cliente"
                          message={`${name} deja de ser piloto de ${org.name}. La cuenta no se elimina: si no tiene otro acceso, quedará en «Cuentas sin acceso» del Equipo NEXUS.`}
                          confirmLabel="Quitar del cliente"
                        />
                      )}
                    </div>
                  </div>
                  <ActionForm action={setPilotLicenseNumber} submitLabel="Guardar" successMessage="Número de licencia guardado." variant="secondary" inline>
                    <input type="hidden" name="organization_id" value={id} />
                    <input type="hidden" name="user_id" value={p.user_id} />
                    <span className="label-caps">Licencia</span>
                    <TextInput
                      name="license_number"
                      aria-label={`Número de licencia de ${name}`}
                      placeholder="Número de licencia"
                      maxLength={64}
                      defaultValue={p.license_number ?? ""}
                      className="!py-1.5 text-xs"
                    />
                  </ActionForm>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <aside className="panel max-w-md p-5">
        <h2 className="label-caps">Dar de alta piloto</h2>
        <p className="mt-2 text-xs text-foreground-subtle">Recibirá un correo para fijar su contraseña y podrá entrar a la app de vuelo.</p>
        <ActionForm action={inviteUser} submitLabel="Dar de alta piloto" successMessage="Piloto dado de alta." className="mt-4 flex flex-col gap-4">
          <input type="hidden" name="kind" value="client" />
          <input type="hidden" name="organization_id" value={id} />
          <input type="hidden" name="member_role" value="client_pilot" />
          <label className="flex flex-col gap-2">
            <span className="label-caps">Correo</span>
            <TextInput name="email" type="email" required autoComplete="off" />
          </label>
          <label className="flex flex-col gap-2">
            <span className="label-caps">Nombre completo</span>
            <TextInput name="full_name" required minLength={2} maxLength={120} autoComplete="off" />
          </label>
        </ActionForm>
      </aside>
    </div>
  );
}
