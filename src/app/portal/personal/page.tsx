import { PortalHeader } from "@/components/inspections/portal/PortalHeader";
import { formatFlightTime } from "@/lib/admin/labels";
import { appPresenceLabel } from "@/lib/inspections/app-presence";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { portalNav, portalRoutes, requirePortalManager } from "@/lib/portal/access";
import { getPortalPilots } from "@/lib/portal/client-data";

export const dynamic = "force-dynamic";
export const metadata = { title: "Personal" };

const TH = "label-caps px-4 py-3 font-normal";
const TD = "px-4 py-3";

/**
 * Personal (solo Gerente): pilotos del cliente (y su Gerente si también vuela) con sus horas de vuelo y su último
 * uso de la app. Sin totales: las horas son de cada piloto.
 */
export default async function PortalPilotsPage() {
  assertInspectionsEnabled();
  const { viewer, ctx } = await requirePortalManager();
  const pilots = await getPortalPilots(ctx.orgId);
  const now = new Date();

  return (
    <>
      <PortalHeader email={viewer.user.email} nav={portalNav(ctx)} active={portalRoutes.pilots} />
      <main className="w-full px-4 py-6 md:px-6 md:py-8">
        <h1 className="text-2xl font-medium">Personal</h1>
        {pilots.status === "error" ? (
          <p className="mt-6 text-sm text-signal-critical">No fue posible cargar el personal.</p>
        ) : pilots.data.length === 0 ? (
          <div className="panel mt-6 p-10 text-center text-sm text-foreground-muted">Aún no hay pilotos.</div>
        ) : (
          <div className="panel mt-6 overflow-x-auto">
            <table className="w-full min-w-[56rem] text-left text-sm">
              <caption className="sr-only">Pilotos del cliente</caption>
              <thead>
                <tr className="border-b border-border-subtle">
                  {["Nombre", "Correo", "No. de licencia", "Horas de vuelo", "Proyectos", "App", "Estado"].map((h) => (
                    <th key={h} scope="col" className={TH}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle align-top">
                {pilots.data.map((p) => (
                  <tr key={p.user_id}>
                    <td className={`${TD} font-medium`}>
                      {p.full_name || "—"}
                      {p.is_manager && <span className="label-caps ml-2 text-foreground-subtle">Gerente</span>}
                    </td>
                    <td className={`${TD} text-xs text-foreground-muted`}>{p.email || "—"}</td>
                    <td className={`${TD} font-mono text-xs`}>{p.license_number || "—"}</td>
                    <td className={`${TD} tabular whitespace-nowrap`}>{formatFlightTime(p.flight_seconds)}</td>
                    <td className={`${TD} text-xs text-foreground-muted`}>
                      {p.projects.length === 0 ? "—" : p.projects.map((pj) => pj.name).join(", ")}
                    </td>
                    <td className={`${TD} whitespace-nowrap text-xs text-foreground-muted`}>{appPresenceLabel(p, now)}</td>
                    <td className={`${TD} text-xs`}>{p.is_active ? "activo" : "inactivo"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </>
  );
}
