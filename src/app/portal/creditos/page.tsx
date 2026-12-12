import { PortalHeader } from "@/components/inspections/portal/PortalHeader";
import { PACKAGE_LABEL } from "@/lib/admin/labels";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { portalNav, portalRoutes, requirePortalManager } from "@/lib/portal/access";
import { getPortalCredits } from "@/lib/portal/client-data";
import { creditStateLabel } from "@/lib/portal/labels";

export const dynamic = "force-dynamic";
export const metadata = { title: "Créditos" };

const TH = "label-caps px-4 py-3 font-normal";
const TD = "px-4 py-3";

/** Créditos (solo Gerente): disponibles en licencias activas y, por proyecto, contratadas / usadas / disponibles. */
export default async function PortalCreditsPage() {
  assertInspectionsEnabled();
  const { viewer, ctx } = await requirePortalManager();
  const credits = await getPortalCredits(ctx.orgId);

  return (
    <>
      <PortalHeader email={viewer.user.email} nav={portalNav(ctx)} active={portalRoutes.credits} />
      <main className="w-full px-4 py-6 md:px-6 md:py-8">
        <h1 className="text-2xl font-medium">Créditos</h1>
        {credits.status === "error" ? (
          <p className="mt-6 text-sm text-signal-critical">No fue posible cargar los créditos.</p>
        ) : (
          <>
            <div className="panel mt-6 inline-flex flex-col gap-1 p-5">
              <span className="label-caps">Disponibles en licencias activas</span>
              <span className="tabular text-3xl font-medium">{credits.data.available_active}</span>
            </div>
            {credits.data.projects.length === 0 ? (
              <div className="panel mt-6 p-10 text-center text-sm text-foreground-muted">Aún no hay proyectos con créditos.</div>
            ) : (
              <div className="panel mt-6 overflow-x-auto">
                <table className="w-full min-w-[40rem] text-left text-sm">
                  <caption className="sr-only">Créditos por proyecto</caption>
                  <thead>
                    <tr className="border-b border-border-subtle">
                      {["Proyecto", "Paquete", "Contratadas", "Usadas", "Disponibles", "Estado"].map((h) => (
                        <th key={h} scope="col" className={TH}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {credits.data.projects.map((p) => (
                      <tr key={p.project_id}>
                        <td className={`${TD} font-medium`}>{p.name}</td>
                        <td className={`${TD} text-xs text-foreground-muted`}>{p.license ? PACKAGE_LABEL[p.license.package] : "—"}</td>
                        <td className={`${TD} tabular`}>{p.contracted}</td>
                        <td className={`${TD} tabular`}>{p.confirmed}</td>
                        <td className={`${TD} tabular`}>{p.available}</td>
                        <td className={`${TD} text-xs`}>{creditStateLabel(p.license)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </main>
    </>
  );
}
