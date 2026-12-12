import { LocalTime } from "@/components/inspections/admin/LocalTime";
import { PortalHeader } from "@/components/inspections/portal/PortalHeader";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { portalNav, portalRoutes, requirePortalManager } from "@/lib/portal/access";
import { getPortalEquipment } from "@/lib/portal/client-data";

export const dynamic = "force-dynamic";
export const metadata = { title: "Equipos" };

const TH = "label-caps px-4 py-3 font-normal";
const TD = "px-4 py-3";

/** Equipos (solo Gerente): controles de las licencias del cliente y drones vistos en sus proyectos. Solo lectura. */
export default async function PortalEquipmentPage() {
  assertInspectionsEnabled();
  const { viewer, ctx } = await requirePortalManager();
  const equipment = await getPortalEquipment(ctx.orgId);

  return (
    <>
      <PortalHeader email={viewer.user.email} nav={portalNav(ctx)} active={portalRoutes.equipment} />
      <main className="w-full px-4 py-6 md:px-6 md:py-8">
        <h1 className="text-2xl font-medium">Equipos</h1>
        {equipment.status === "error" ? (
          <p className="mt-6 text-sm text-signal-critical">No fue posible cargar los equipos.</p>
        ) : (
          <div className="mt-6 flex flex-col gap-8">
            <section>
              <h2 className="label-caps">Controles</h2>
              {equipment.data.controllers.length === 0 ? (
                <div className="panel mt-3 p-6 text-sm text-foreground-muted">Aún no hay controles.</div>
              ) : (
                <div className="panel mt-3 overflow-x-auto">
                  <table className="w-full min-w-[48rem] text-left text-sm">
                    <caption className="sr-only">Controles del cliente</caption>
                    <thead>
                      <tr className="border-b border-border-subtle">
                        {["Serie", "Etiqueta", "Proyecto", "Estado", "Permisos en mano", "Último uso"].map((h) => (
                          <th key={h} scope="col" className={TH}>
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-subtle align-top">
                      {equipment.data.controllers.map((c) => (
                        <tr key={`${c.rc_serial}-${c.activated_at}`}>
                          <td className={`${TD} font-mono text-xs`}>{c.rc_serial}</td>
                          <td className={`${TD} text-xs text-foreground-muted`}>{c.label || "—"}</td>
                          <td className={TD}>{c.project_name}</td>
                          <td className={`${TD} text-xs`}>
                            {c.status === "revoked" ? <span className="text-signal-critical">Quitado</span> : "Activo"}
                          </td>
                          <td className={`${TD} tabular`}>{c.open_permits}</td>
                          <td className={`${TD} whitespace-nowrap text-xs text-foreground-muted`}>
                            {c.last_seen_at ? <LocalTime iso={c.last_seen_at} /> : "Sin sincronizar"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section>
              <h2 className="label-caps">Drones</h2>
              {equipment.data.drones.length === 0 ? (
                <div className="panel mt-3 p-6 text-sm text-foreground-muted">Aún no hay drones.</div>
              ) : (
                <div className="panel mt-3 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <caption className="sr-only">Drones del cliente</caption>
                    <thead>
                      <tr className="border-b border-border-subtle">
                        {["Serie", "Último uso"].map((h) => (
                          <th key={h} scope="col" className={TH}>
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-subtle">
                      {equipment.data.drones.map((d) => (
                        <tr key={d.aircraft_serial}>
                          <td className={`${TD} font-mono text-xs`}>{d.aircraft_serial}</td>
                          <td className={`${TD} whitespace-nowrap text-xs text-foreground-muted`}>
                            {d.last_seen_at ? <LocalTime iso={d.last_seen_at} /> : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </>
  );
}
