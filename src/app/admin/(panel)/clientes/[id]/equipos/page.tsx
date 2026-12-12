import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { LocalTime } from "@/components/inspections/admin/LocalTime";
import { getClientEquipment } from "@/lib/admin/client-data";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";

export const metadata = { title: "Equipos del cliente" };

const TH = "label-caps px-4 py-3 font-normal";
const TD = "px-4 py-3";

/** Pestaña Equipos (solo admin): controles de las licencias del cliente y drones vistos en sus proyectos. Solo lectura. */
export default async function ClientEquipmentPage({ params }: { params: Promise<{ id: string }> }) {
  assertInspectionsEnabled();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const viewer = await requireStaff();
  if (viewer.platformRole !== "admin") notFound();
  const equipment = await getClientEquipment(id);
  if (!equipment) return <p className="text-sm text-signal-critical">No fue posible cargar los equipos.</p>;
  const { controllers, drones } = equipment;

  return (
    <div className="flex flex-col gap-8">
      <section>
        <h2 className="label-caps">Controles</h2>
        <p className="mt-1 text-xs text-foreground-subtle">Para quitar, reactivar o etiquetar un control, ve a la pestaña Licencia de su proyecto.</p>
        {controllers.length === 0 ? (
          <div className="panel mt-3 p-6 text-sm text-foreground-muted">Ningún control ha activado las licencias de este cliente.</div>
        ) : (
          <div className="panel mt-3 overflow-x-auto">
            <table className="w-full min-w-[48rem] text-left text-sm">
              <caption className="sr-only">Controles del cliente</caption>
              <thead>
                <tr className="border-b border-border-subtle">
                  {["Serie", "Etiqueta", "Proyecto", "Activado", "Visto por última vez", "Estado"].map((h) => (
                    <th key={h} scope="col" className={TH}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle align-top">
                {controllers.map((c) => (
                  <tr key={c.id}>
                    <td className={`${TD} font-mono text-xs`}>{c.rc_serial}</td>
                    <td className={`${TD} text-xs text-foreground-muted`}>{c.label || "—"}</td>
                    <td className={TD}>
                      <Link href={adminRoutes.project(c.project_id, "licencia")} className="text-foreground-muted hover:text-foreground">
                        {c.project_name}
                      </Link>
                    </td>
                    <td className={`${TD} whitespace-nowrap text-xs text-foreground-muted`}>
                      <LocalTime iso={c.activated_at} />
                    </td>
                    <td className={`${TD} whitespace-nowrap text-xs text-foreground-muted`}>
                      {c.last_seen_at ? <LocalTime iso={c.last_seen_at} /> : "Sin sincronizar"}
                    </td>
                    <td className={`${TD} text-xs`}>
                      {c.revoked_at ? <span className="text-signal-critical">Quitado</span> : "Activo"}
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
        {drones.length === 0 ? (
          <div className="panel mt-3 p-6 text-sm text-foreground-muted">Aún no se ha visto ningún dron en los proyectos de este cliente.</div>
        ) : (
          <div className="panel mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Drones del cliente</caption>
              <thead>
                <tr className="border-b border-border-subtle">
                  {["Serie", "Visto por última vez"].map((h) => (
                    <th key={h} scope="col" className={TH}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {drones.map((d) => (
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
  );
}
