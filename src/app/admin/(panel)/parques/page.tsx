import Link from "next/link";
import { ActionForm } from "@/components/inspections/admin/ActionForm";
import { MachinesFields } from "@/components/inspections/admin/MachinesFields";
import { SiteFields } from "@/components/inspections/admin/SiteFields";
import { SitesMapLoader } from "@/components/inspections/map/SitesMapLoader";
import { adminRoutes } from "@/lib/admin/routes";
import { requireAdmin } from "@/lib/auth/viewer";
import { catalogOrgSlug } from "@/lib/inspections/catalog";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { SITE_KIND_LABEL } from "@/lib/inspections/labels";
import { createSessionClient } from "@/services/supabase/server";
import { upsertSite } from "@/app/admin/_actions/catalog";

export const metadata = { title: "Parques" };

type SiteRow = {
  id: string;
  name: string;
  kind: keyof typeof SITE_KIND_LABEL;
  state: string | null;
  city: string | null;
  organizations: { name: string } | null;
  assets: { count: number }[];
};

function SiteList({ sites, showClient }: { sites: SiteRow[]; showClient: boolean }) {
  return (
    <ul className="panel mt-4 divide-y divide-border-subtle">
      {sites.map((s) => {
        const n = s.assets[0]?.count ?? 0;
        return (
          <li key={s.id}>
            <Link href={adminRoutes.park(s.id)} className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-surface-raised">
              <div className="min-w-0">
                <div className="truncate font-medium">{s.name}</div>
                <div className="text-xs text-foreground-subtle">
                  {[SITE_KIND_LABEL[s.kind], showClient && s.organizations?.name, s.state, s.city].filter(Boolean).join(" · ")}
                </div>
              </div>
              <span className="tabular whitespace-nowrap text-xs text-foreground-muted">
                {n} {n === 1 ? "máquina" : "máquinas"}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Catálogo de parques de NEXUS. Los parques de clientes (datos anteriores) se listan aparte, sin crear más. */
export default async function SitesPage() {
  assertInspectionsEnabled();
  await requireAdmin();
  const sb = await createSessionClient();

  const [sites, catOrg] = sb
    ? await Promise.all([
        sb.from("sites").select("id, name, kind, organization_id, state, city, lat, lon, organizations(name), assets(count)").order("name"),
        sb.from("organizations").select("id").eq("slug", catalogOrgSlug()).maybeSingle(),
      ])
    : [null, null];
  const catalogOrgId = catOrg?.data?.id ?? null;
  const all = sites?.data ?? [];
  const catalog = all.filter((s) => s.organization_id === catalogOrgId);
  const legacy = all.filter((s) => s.organization_id !== catalogOrgId);

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_24rem]">
      <section className="min-w-0">
        <h1 className="text-2xl font-medium">Parques</h1>
        <p className="mt-1 text-sm text-foreground-muted">Catálogo NEXUS: cada proyecto se liga a sus parques.</p>
        {(!sb || sites?.error) && <p className="mt-4 text-sm text-signal-critical">No fue posible cargar los parques.</p>}
        {sites?.data && !catalogOrgId && <p className="mt-4 text-sm text-signal-critical">El catálogo de parques no está disponible.</p>}
        {sites?.data && catalog.length === 0 && (
          <div className="panel mt-6 p-10 text-center text-sm text-foreground-muted">Aún no hay parques en el catálogo.</div>
        )}
        {catalog.length > 0 && (
          <div className="mt-6">
            <SitesMapLoader
              sites={catalog.map((s) => ({
                id: s.id,
                name: s.name,
                state: s.state,
                city: s.city,
                lat: s.lat,
                lon: s.lon,
                assets: s.assets[0]?.count ?? 0,
              }))}
            />
          </div>
        )}
        {catalog.length > 0 && <SiteList sites={catalog} showClient={false} />}
        {legacy.length > 0 && (
          <>
            <h2 className="label-caps mt-10">Parques de clientes (anteriores)</h2>
            <SiteList sites={legacy} showClient />
          </>
        )}
      </section>

      {catalogOrgId && (
        <aside className="panel h-fit p-5">
          <h2 className="label-caps">Nuevo parque</h2>
          <p className="mt-1 text-xs text-foreground-subtle">Se crea en el catálogo NEXUS, con sus máquinas.</p>
          <ActionForm action={upsertSite} submitLabel="Crear" successMessage="Parque creado." className="mt-4 flex flex-col gap-4">
            <SiteFields />
            <MachinesFields compact />
          </ActionForm>
        </aside>
      )}
    </div>
  );
}
