import { adminRoutes } from "@/lib/admin/routes";
import Link from "next/link";
import { ActionForm } from "@/components/inspections/admin/ActionForm";
import { OrgFilter } from "@/components/inspections/admin/OrgFilter";
import { SiteFields } from "@/components/inspections/admin/SiteFields";
import { SitesMapLoader } from "@/components/inspections/map/SitesMapLoader";
import { requireAdmin } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { SITE_KIND_LABEL, orgParam } from "@/lib/inspections/labels";
import { createSessionClient } from "@/services/supabase/server";
import { upsertSite } from "@/app/admin/_actions/catalog";

export const metadata = { title: "Parques" };

export default async function SitesPage({ searchParams }: { searchParams: Promise<{ org?: string | string[] }> }) {
  assertInspectionsEnabled();
  const org = orgParam((await searchParams).org);
  await requireAdmin();
  const sb = await createSessionClient();

  let sitesQuery = sb?.from("sites").select("id, name, kind, organization_id, state, city, lat, lon, organizations(name), assets(count)").order("name");
  if (sitesQuery && org) sitesQuery = sitesQuery.eq("organization_id", org);
  const [sites, orgs] =
    sb && sitesQuery ? await Promise.all([sitesQuery, sb.from("organizations").select("id, name").order("name")]) : [null, null];
  const orgList = orgs?.data ?? [];

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_22rem]">
      <section className="min-w-0">
        <h1 className="text-2xl font-medium">Parques</h1>
        <OrgFilter basePath={adminRoutes.parks} orgs={orgList} selected={org} />
        {(!sb || sites?.error) && <p className="mt-4 text-sm text-signal-critical">No fue posible cargar los parques.</p>}
        {sites?.data && sites.data.length === 0 && (
          <div className="panel mt-6 p-10 text-center text-sm text-foreground-muted">
            {org ? "Este cliente aún no tiene parques." : "Aún no hay parques."}
          </div>
        )}
        {sites?.data && sites.data.length > 0 && (
          <div className="mt-6">
            <SitesMapLoader
              sites={sites.data.map((s) => ({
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
        {sites?.data && sites.data.length > 0 && (
          <ul className="panel mt-6 divide-y divide-border-subtle">
            {sites.data.map((s) => {
              const n = s.assets[0]?.count ?? 0;
              return (
                <li key={s.id}>
                  <Link
                    href={adminRoutes.park(s.id)}
                    className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-surface-raised"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{s.name}</div>
                      <div className="text-xs text-foreground-subtle">
                        {[SITE_KIND_LABEL[s.kind], s.organizations?.name, s.state, s.city].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                    <span className="tabular whitespace-nowrap text-xs text-foreground-muted">
                      {n} {n === 1 ? "activo" : "activos"}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <aside className="panel h-fit p-5">
        <h2 className="label-caps">Nuevo parque</h2>
        <ActionForm action={upsertSite} submitLabel="Crear" successMessage="Parque creado." className="mt-4 flex flex-col gap-4">
          <SiteFields orgs={orgList} organizationId={org} />
        </ActionForm>
      </aside>
    </div>
  );
}
