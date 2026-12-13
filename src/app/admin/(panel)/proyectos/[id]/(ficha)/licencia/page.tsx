import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { TextInput } from "@/components/assessment/fields";
import { ConfirmAction } from "@/components/admin/ConfirmAction";
import { ActionForm, SelectField } from "@/components/inspections/admin/ActionForm";
import { LocalTime } from "@/components/inspections/admin/LocalTime";
import { Button } from "@/components/ui/Button";
import { LICENSE_STATUS_LABEL, PACKAGE_LABEL, type LicensePackage, type LicenseStatus } from "@/lib/admin/labels";
import { getClientEquipment } from "@/lib/admin/client-data";
import { getProject } from "@/lib/admin/project-data";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { contractMachinesMax, machineCapMessage, machinesText } from "@/lib/inspections/license-rules";
import { createSessionClient } from "@/services/supabase/server";
import {
  releaseForfeited,
  releaseReservation,
  restoreController,
  revokeController,
  saveLicense,
  setControllerLabel,
  setLicenseStatus,
} from "@/app/admin/_actions/licenses";

export const metadata = { title: "Licencia del proyecto" };

// La cabecera (layout) muestra «Eliminar proyecto» en esta pestaña: sus acciones heredan este límite.
export const maxDuration = 300;

const PAGE_SIZE = 50;
const DEFAULT_LEASE_SIZE = 10;
const REVOKE_TEXT = "El control ya no podrá volar este proyecto; sus turbinas sin usar quedan como perdidas hasta que las devuelvas";

const USAGE_STATES = ["reserved", "completed", "confirmed"] as const;
type UsageState = (typeof USAGE_STATES)[number];
const USAGE_STATE_LABEL: Record<UsageState, string> = {
  reserved: "Reservada",
  completed: "Completada, esperando confirmación",
  confirmed: "Confirmada",
};
const STATE_FILTER_LABEL: Record<UsageState, string> = { reserved: "Reservadas", completed: "Completadas", confirmed: "Confirmadas" };
const METHOD_LABEL = { one_stop: "One Stop", three_stop: "Three Stop" } as const;

/** Forma de `admin_license_overview(p_project)` (jsonb). */
type LicenseOverview = {
  license: { id: string; package: LicensePackage; machines_total: number; max_controllers: number; lease_size: number; status: LicenseStatus } | null;
  contracted: number;
  confirmed: number;
  in_progress: number;
  in_open_leases: number;
  forfeited_pending: number;
  overage: number;
  available: number;
};

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const turbinas = (n: number) => `${n} ${n === 1 ? "turbina" : "turbinas"}`;

/** Pestaña Licencia (solo admin): saldo, contrato, controles, turbinas y lotes perdidos del proyecto. */
export default async function ProjectLicensePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ estado?: string | string[]; pagina?: string | string[] }>;
}) {
  assertInspectionsEnabled();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const viewer = await requireStaff();
  if (viewer.platformRole !== "admin") notFound();
  const sb = await createSessionClient();
  if (!sb) notFound();

  const sp = await searchParams;
  const estadoParam = one(sp.estado);
  const estado = USAGE_STATES.find((s) => s === estadoParam) ?? null;
  const pagina = Math.max(1, Number.parseInt(one(sp.pagina) ?? "1", 10) || 1);

  const project = await getProject(id);
  if (!project) notFound();

  const [{ data: overviewData, error: overviewError }, capResult] = await Promise.all([
    sb.rpc("admin_license_overview", { p_project: id }),
    sb.rpc("project_machine_cap", { p: id }),
  ]);
  if (overviewError || !overviewData) return <p className="text-sm text-signal-critical">No fue posible cargar la licencia.</p>;
  const overview = overviewData as unknown as LicenseOverview;
  const license = overview.license;
  // Tope de máquinas (assets de los parques del proyecto). Si no se pudo leer, el formulario va sin tope: la base lo exige igual.
  const cap = capResult.error || typeof capResult.data !== "number" ? null : capResult.data;

  if (!license) {
    return (
      <section className="panel p-5">
        <h2 className="label-caps">Contrato</h2>
        <p className="mt-2 text-sm text-foreground-muted">Este proyecto aún no tiene licencia.</p>
        <ContractForm projectId={id} license={null} cap={cap} />
      </section>
    );
  }

  let usagesQuery = sb
    .from("license_usages")
    .select("id, state, method, rc_serial, aircraft_serial, overage, reserved_at, completed_at, confirmed_at, assets(name)", { count: "exact" })
    .eq("license_id", license.id);
  if (estado) usagesQuery = usagesQuery.eq("state", estado);

  const [equipment, usages, leases] = await Promise.all([
    getClientEquipment(project.organization_id),
    usagesQuery
      .order("reserved_at", { ascending: false, nullsFirst: false })
      .order("completed_at", { ascending: false, nullsFirst: false })
      .order("id")
      .range((pagina - 1) * PAGE_SIZE, pagina * PAGE_SIZE - 1),
    sb
      .from("license_leases")
      .select("id, rc_serial, permits, returned, issued_at, closed_at")
      .eq("license_id", license.id)
      .eq("status", "forfeited")
      .order("closed_at", { ascending: false, nullsFirst: false })
      .order("issued_at", { ascending: false }),
  ]);

  const controllers = equipment ? equipment.controllers.filter((c) => c.project_id === id) : null;
  const activeControllers = controllers?.filter((c) => !c.revoked_at).length ?? 0;

  // Turbinas sin usar de cada lote perdido = permisos − consumidos (usos del lote) − devueltos.
  // Los consumidos salen de una sola consulta para todos los lotes (como mucho `permits` filas por lote).
  // Si el conteo falla, `unused` es null: se muestra «—» y no se ofrece devolver.
  const lostIds = (leases.data ?? []).map((l) => l.id);
  const consumed = lostIds.length
    ? await sb.from("license_usages").select("lease_id").in("lease_id", lostIds)
    : { data: [] as { lease_id: string | null }[], error: null };
  const consumedBy = new Map<string, number>();
  for (const u of consumed.data ?? []) if (u.lease_id) consumedBy.set(u.lease_id, (consumedBy.get(u.lease_id) ?? 0) + 1);
  const lostLeases = leases.data
    ? leases.data.map((l) => ({
        ...l,
        unused: consumed.error ? null : Math.max(0, l.permits - (consumedBy.get(l.id) ?? 0) - l.returned),
      }))
    : null;

  // Una página más allá del final: PostgREST responde PGRST103 (rango no satisfacible); es una página vacía.
  const pastEnd = usages.error?.code === "PGRST103";
  const usageRows = pastEnd ? [] : usages.data;
  const usagesFailed = usages.error && !pastEnd;
  const total = usages.count ?? 0;
  const pageHref = (p: number) => {
    const q = new URLSearchParams();
    if (estado) q.set("estado", estado);
    if (p > 1) q.set("pagina", String(p));
    const s = q.toString();
    return `${adminRoutes.project(id, "licencia")}${s ? `?${s}` : ""}`;
  };

  return (
    <div className="flex flex-col gap-8">
      <section>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Counter label="Contratadas" value={overview.contracted} />
          <Counter label="Confirmadas" value={overview.confirmed} />
          <Counter label="En curso" value={overview.in_progress} hint="reservadas / completadas" />
          <Counter label="En lotes de controles" value={overview.in_open_leases} />
          <Counter label="Disponibles" value={overview.available} />
        </dl>
        {(overview.forfeited_pending > 0 || overview.overage > 0) && (
          <p className="mt-2 text-xs text-signal-critical">
            {overview.forfeited_pending > 0 && <span>{overview.forfeited_pending} perdidas sin devolver</span>}
            {overview.forfeited_pending > 0 && overview.overage > 0 && " · "}
            {overview.overage > 0 && <span>{overview.overage} excedentes</span>}
          </p>
        )}
      </section>

      <section className="panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="label-caps">Contrato · {LICENSE_STATUS_LABEL[license.status]}</h2>
          {license.status !== "finished" && (
            <ActionForm
              action={setLicenseStatus}
              submitLabel={license.status === "active" ? "Suspender" : "Reactivar"}
              variant="secondary"
              inline
            >
              <input type="hidden" name="license_id" value={license.id} />
              <input type="hidden" name="status" value={license.status === "active" ? "suspended" : "active"} />
            </ActionForm>
          )}
        </div>
        {license.status === "finished" && (
          <p className="mt-2 text-sm text-foreground-muted">Terminada: sube las máquinas contratadas para reabrirla.</p>
        )}
        <ContractForm projectId={id} license={license} cap={cap} />
      </section>

      <section>
        <h2 className="label-caps">
          Controles ({activeControllers} de {license.max_controllers})
        </h2>
        {!controllers && <p className="mt-3 text-sm text-signal-critical">No fue posible cargar los controles.</p>}
        {controllers && controllers.length === 0 && (
          <div className="panel mt-3 p-6 text-sm text-foreground-muted">Ningún control ha activado esta licencia todavía.</div>
        )}
        {controllers && controllers.length > 0 && (
          <ul className="panel mt-3 divide-y divide-border-subtle">
            {controllers.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0">
                  <div className="font-mono text-sm">{c.rc_serial}</div>
                  <div className="mt-1 text-xs text-foreground-subtle">
                    Activado <LocalTime iso={c.activated_at} />
                    {" · "}
                    {c.last_seen_at ? (
                      <>
                        Visto <LocalTime iso={c.last_seen_at} />
                      </>
                    ) : (
                      "Sin sincronizar"
                    )}
                    {` · Lote con ${turbinas(c.open_permits)}`}
                    {c.revoked_at && (
                      <span className="text-signal-critical">
                        {" · "}Quitado el <LocalTime iso={c.revoked_at} />
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <ActionForm action={setControllerLabel} submitLabel="Guardar" successMessage="Etiqueta guardada." variant="secondary" inline>
                    <input type="hidden" name="controller_id" value={c.id} />
                    <TextInput name="label" aria-label="Etiqueta" placeholder="Etiqueta" maxLength={60} defaultValue={c.label ?? ""} className="!py-1.5 text-xs" />
                  </ActionForm>
                  {c.revoked_at ? (
                    <ActionForm action={restoreController} submitLabel="Reactivar" successMessage="Control reactivado." variant="secondary" inline>
                      <input type="hidden" name="controller_id" value={c.id} />
                    </ActionForm>
                  ) : (
                    <ConfirmAction
                      action={revokeController}
                      fields={{ controller_id: c.id }}
                      label="Quitar control"
                      title="Quitar control"
                      message={REVOKE_TEXT}
                      confirmLabel="Quitar control"
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="label-caps">Turbinas{pastEnd ? "" : ` (${total})`}</h2>
          <form method="get" action={adminRoutes.project(id, "licencia")} className="flex items-end gap-2">
            <SelectField label="Estado" name="estado" defaultValue={estado ?? ""}>
              <option value="">Todas</option>
              {USAGE_STATES.map((s) => (
                <option key={s} value={s}>
                  {STATE_FILTER_LABEL[s]}
                </option>
              ))}
            </SelectField>
            <Button type="submit" variant="secondary" className="px-3 py-3 text-xs">
              Filtrar
            </Button>
          </form>
        </div>
        {usagesFailed && <p className="mt-3 text-sm text-signal-critical">No fue posible cargar las turbinas.</p>}
        {usageRows && usageRows.length === 0 && (
          <div className="panel mt-3 p-6 text-sm text-foreground-muted">
            {pastEnd ? "No hay turbinas en esta página." : estado ? "No hay turbinas en este estado." : "Ninguna turbina ha usado esta licencia todavía."}
          </div>
        )}
        {usageRows && usageRows.length > 0 && (
          <ul className="panel mt-3 divide-y divide-border-subtle">
            {usageRows.map((u) => {
              const when = u.confirmed_at ?? u.completed_at ?? u.reserved_at;
              return (
                <li key={u.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{u.assets?.name ?? "Turbina"}</div>
                    <div className="text-xs text-foreground-subtle">
                      {USAGE_STATE_LABEL[u.state]}
                      {u.overage && <span className="text-signal-critical"> · Excedente</span>}
                      {u.method && ` · ${METHOD_LABEL[u.method]}`}
                      {u.rc_serial && (
                        <>
                          {" · control "}
                          <span className="font-mono">{u.rc_serial}</span>
                        </>
                      )}
                      {u.aircraft_serial && (
                        <>
                          {" · dron "}
                          <span className="font-mono">{u.aircraft_serial}</span>
                        </>
                      )}
                      {when && (
                        <>
                          {" · "}
                          <LocalTime iso={when} />
                        </>
                      )}
                    </div>
                  </div>
                  {u.state === "reserved" && (
                    <ConfirmAction
                      action={releaseReservation}
                      fields={{ usage_id: u.id }}
                      label="Liberar reserva"
                      title="Liberar reserva"
                      message={`${u.assets?.name ?? "La turbina"} deja de estar reservada. El permiso vuelve al lote del control que la reservó; si ese lote se perdió, queda en Lotes perdidos para devolverlo; si ya se cerró, vuelve al saldo disponible.`}
                      confirmLabel="Liberar reserva"
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {(pagina > 1 || pagina * PAGE_SIZE < total) && (
          <nav aria-label="Páginas" className="mt-3 flex items-center justify-between text-xs">
            {pagina > 1 ? (
              <Link href={pageHref(pagina - 1)} className="text-foreground-muted hover:text-foreground">
                ← Anterior
              </Link>
            ) : (
              <span />
            )}
            <span className="tabular text-foreground-subtle">Página {pagina}</span>
            {pagina * PAGE_SIZE < total ? (
              <Link href={pageHref(pagina + 1)} className="text-foreground-muted hover:text-foreground">
                Siguiente →
              </Link>
            ) : (
              <span />
            )}
          </nav>
        )}
      </section>

      <section>
        <h2 className="label-caps">Lotes perdidos</h2>
        <p className="mt-1 text-xs text-foreground-subtle">Lotes de controles quitados o de instalaciones borradas.</p>
        {!lostLeases && <p className="mt-3 text-sm text-signal-critical">No fue posible cargar los lotes perdidos.</p>}
        {lostLeases && lostLeases.length === 0 && <div className="panel mt-3 p-6 text-sm text-foreground-muted">No hay lotes perdidos.</div>}
        {lostLeases && lostLeases.length > 0 && (
          <ul className="panel mt-3 divide-y divide-border-subtle">
            {lostLeases.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0 text-sm">
                  Perdido el <LocalTime iso={l.closed_at ?? l.issued_at} />
                  <div className="text-xs text-foreground-subtle">
                    control <span className="font-mono">{l.rc_serial}</span> · lote del <LocalTime iso={l.issued_at} /> ·{" "}
                    {l.unused === null ? "—" : `${turbinas(l.unused)} sin usar`}
                  </div>
                </div>
                {l.unused === null ? null : l.unused > 0 ? (
                  <ActionForm action={releaseForfeited} submitLabel="Devolver al saldo" successMessage="Turbinas devueltas al saldo." variant="secondary" inline>
                    <input type="hidden" name="lease_id" value={l.id} />
                  </ActionForm>
                ) : (
                  <span className="text-xs text-foreground-muted">Devuelto</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Counter({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="panel p-4">
      <dt className="label-caps">{label}</dt>
      <dd className="tabular mt-1 text-2xl font-medium">{value}</dd>
      {hint && <dd className="text-xs text-foreground-subtle">{hint}</dd>}
    </div>
  );
}

/**
 * Contrato: paquete, máquinas (hasta el tope `cap`), controles y turbinas por lote. Sin licencia, «Crear licencia».
 * Con tope 0 y sin licencia no hay formulario: primero se liga un parque; con licencia solo se pueden bajar las máquinas.
 */
function ContractForm({ projectId, license, cap }: { projectId: string; license: LicenseOverview["license"]; cap: number | null }) {
  if (cap === 0 && !license) return <p className="mt-4 text-sm text-foreground-muted">{machineCapMessage("machines_over_project", 0)}</p>;
  return (
    <ActionForm
      action={saveLicense}
      submitLabel={license ? "Guardar" : "Crear licencia"}
      successMessage={license ? "Contrato guardado." : "Licencia creada."}
      className="mt-4 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end"
    >
      <input type="hidden" name="project_id" value={projectId} />
      <div className="sm:w-48">
        <SelectField label="Paquete" name="package" required defaultValue={license?.package ?? ""}>
          {!license && <option value="">Elige…</option>}
          {Object.entries(PACKAGE_LABEL).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </SelectField>
      </div>
      <label className="flex flex-col gap-2 sm:w-32">
        <span className="label-caps">Máquinas</span>
        <TextInput
          name="machines_total"
          type="number"
          required
          min={1}
          max={contractMachinesMax(cap, license?.machines_total ?? null)}
          step={1}
          defaultValue={license?.machines_total}
        />
        {cap !== null && (
          <span className="text-xs text-foreground-subtle">
            {license && license.machines_total > cap
              ? `máximo ${cap}; esta licencia ya cuenta ${machinesText(license.machines_total)}`
              : `máximo ${cap}`}
          </span>
        )}
        {cap === 0 && (
          <span className="text-xs text-foreground-subtle">El proyecto no tiene parques ligados: solo se pueden bajar las máquinas.</span>
        )}
      </label>
      <label className="flex flex-col gap-2 sm:w-32">
        <span className="label-caps">Controles</span>
        <TextInput name="max_controllers" type="number" required min={1} step={1} defaultValue={license?.max_controllers} />
      </label>
      <label className="flex flex-col gap-2 sm:w-40">
        <span className="label-caps">Turbinas por lote</span>
        <TextInput name="lease_size" type="number" min={1} max={100} step={1} defaultValue={license?.lease_size ?? DEFAULT_LEASE_SIZE} />
      </label>
    </ActionForm>
  );
}
