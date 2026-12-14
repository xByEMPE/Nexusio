import Link from "next/link";
import { ReportsTabs } from "@/components/reports/ReportsTabs";
import { versionLabel } from "@/components/reports/report-links";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { dayEndIso, dayStartIso } from "@/lib/inspections/activity-log";
import { clampPage, formatMexicoDateTime, parseDownloadFilters, DOWNLOADS_PAGE_SIZE } from "@/lib/reports/downloads-filters";
import { createSessionClient } from "@/services/supabase/server";

export const metadata = { title: "Descargas de reportes" };
export const dynamic = "force-dynamic";

const FIELD =
  "w-full rounded-[2px] border border-border-strong bg-background-base px-3 py-2 text-sm text-foreground focus:border-accent-primary focus:outline-none focus:ring-1 focus:ring-accent-primary/50";

const FORMAT_LABEL: Record<string, string> = { pdf: "PDF", xlsx: "Excel" };

export default async function ReportDownloadsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  assertInspectionsEnabled();
  await requireStaff();
  const sb = await createSessionClient();
  const filters = parseDownloadFilters(await searchParams);
  let page = filters.page;

  // La RLS decide qué filas se ven: el admin todas; el técnico, las de sus proyectos.
  let rows: { id: number; inspection_id: string | null; project_id: string | null; user_id: string | null; language: string | null; format: string | null; data_hash: string | null; downloaded_at: string }[] = [];
  let total = 0;
  let loadError = false;
  let projects: { id: string; name: string }[] = [];
  let userOptions: { id: string; label: string }[] = [];
  const names = new Map<string, string>();
  const inspections = new Map<string, string>();

  if (sb) {
    const pageQuery = (n: number) => {
      const from = (n - 1) * DOWNLOADS_PAGE_SIZE;
      let q = sb
        .from("report_downloads")
        .select("id, inspection_id, project_id, user_id, language, format, data_hash, downloaded_at", { count: "exact" })
        .order("downloaded_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + DOWNLOADS_PAGE_SIZE - 1);
      if (filters.project) q = q.eq("project_id", filters.project);
      if (filters.user) q = q.eq("user_id", filters.user);
      if (filters.from) q = q.gte("downloaded_at", dayStartIso(filters.from));
      if (filters.to) q = q.lte("downloaded_at", dayEndIso(filters.to));
      return q;
    };
    const [firstTry, proj, who] = await Promise.all([
      pageQuery(page),
      sb.from("projects").select("id, name").order("name").limit(500),
      sb.from("report_downloads").select("user_id").not("user_id", "is", null).order("downloaded_at", { ascending: false }).limit(2000),
    ]);
    let res = firstTry;
    // ?pagina fuera de rango (PostgREST responde 416, PGRST103, o una página vacía): se muestra la última que existe.
    if (page > 1 && (res.error?.code === "PGRST103" || (!res.error && (res.data ?? []).length === 0))) {
      const firstPage = await pageQuery(1);
      page = clampPage(page, firstPage.count ?? 0, DOWNLOADS_PAGE_SIZE);
      res = page === 1 ? firstPage : await pageQuery(page);
    }
    if (res.error) loadError = true;
    rows = res.data ?? [];
    total = res.count ?? 0;
    projects = proj.data ?? [];

    const userIds = [...new Set([...(who.data ?? []).map((r) => r.user_id as string), ...rows.map((r) => r.user_id).filter((v): v is string => !!v)])];
    const inspIds = [...new Set(rows.map((r) => r.inspection_id).filter((v): v is string => !!v))];
    const [profiles, insps] = await Promise.all([
      userIds.length ? sb.from("profiles").select("id, full_name, email").in("id", userIds) : Promise.resolve({ data: [] }),
      inspIds.length ? sb.from("inspections").select("id, assets(name)").in("id", inspIds) : Promise.resolve({ data: [] }),
    ]);
    for (const p of profiles.data ?? []) names.set(p.id, p.full_name?.trim() || p.email || "Usuario sin nombre");
    for (const i of insps.data ?? []) inspections.set(i.id, i.assets?.name ?? "—");
    userOptions = userIds.map((id) => ({ id, label: names.get(id) ?? "Usuario" })).sort((a, b) => a.label.localeCompare(b.label, "es"));
  }
  const projectName = new Map(projects.map((p) => [p.id, p.name]));

  const pages = Math.max(1, Math.ceil(total / DOWNLOADS_PAGE_SIZE));
  const qs = (page: number) => {
    const p = new URLSearchParams();
    if (filters.project) p.set("proyecto", filters.project);
    if (filters.user) p.set("usuario", filters.user);
    if (filters.from) p.set("desde", filters.from);
    if (filters.to) p.set("hasta", filters.to);
    if (page > 1) p.set("pagina", String(page));
    const s = p.toString();
    return s ? `${adminRoutes.reports}?${s}` : adminRoutes.reports;
  };
  const hasFilters = Boolean(filters.project || filters.user || filters.from || filters.to);

  return (
    <div>
      <h1 className="text-2xl font-medium">Reportes</h1>
      <p className="mt-1 mb-4 max-w-3xl text-sm text-foreground-muted">
        Registro de descargas de reportes, de lo más reciente a lo más antiguo. Solo lo ve el personal de NEXUS; un técnico ve únicamente sus proyectos.
      </p>
      <ReportsTabs active="descargas" />

      <form method="get" className="panel grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Filtros de descargas">
        <label className="flex flex-col gap-1.5">
          <span className="label-caps">Proyecto</span>
          <select name="proyecto" defaultValue={filters.project ?? ""} className={FIELD}>
            <option value="">Todos</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="label-caps">Usuario</span>
          <select name="usuario" defaultValue={filters.user ?? ""} className={FIELD}>
            <option value="">Todos</option>
            {userOptions.map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="label-caps">Desde</span>
          <input type="date" name="desde" defaultValue={filters.from ?? ""} className={FIELD} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="label-caps">Hasta</span>
          <input type="date" name="hasta" defaultValue={filters.to ?? ""} className={FIELD} />
        </label>
        <div className="flex items-center gap-3 sm:col-span-2 lg:col-span-4">
          <button type="submit" className="rounded-[2px] bg-accent-button px-4 py-2 text-sm font-medium text-on-accent hover:bg-telemetry-active hover:text-background-base">
            Filtrar
          </button>
          {hasFilters && (
            <Link href={adminRoutes.reports} className="text-xs text-foreground-muted hover:text-foreground">
              Limpiar filtros
            </Link>
          )}
          <span className="text-xs text-foreground-subtle">Las fechas son de la Ciudad de México.</span>
        </div>
      </form>

      {loadError && (
        <p role="alert" className="mt-6 text-sm text-signal-critical">
          No se pudo cargar el registro.
        </p>
      )}
      {!loadError && rows.length === 0 && (
        <div className="panel mt-6 p-6 text-sm text-foreground-muted">{hasFilters ? "No hay descargas que coincidan con los filtros." : "Aún no hay descargas registradas."}</div>
      )}
      {rows.length > 0 && (
        <div className="panel mt-6 overflow-x-auto">
          <table className="w-full min-w-[56rem] text-left text-sm">
            <caption className="sr-only">Descargas de reportes</caption>
            <thead>
              <tr className="border-b border-border-subtle">
                {["Fecha y hora", "Usuario", "Proyecto", "Inspección", "Idioma", "Formato", "Versión"].map((h) => (
                  <th key={h} scope="col" className="label-caps px-4 py-3 font-normal">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="tabular whitespace-nowrap px-4 py-3 text-xs text-foreground-muted">{formatMexicoDateTime(r.downloaded_at)}</td>
                  <td className="px-4 py-3">{(r.user_id && names.get(r.user_id)) || "—"}</td>
                  <td className="px-4 py-3 text-xs text-foreground-muted">{(r.project_id && projectName.get(r.project_id)) || "—"}</td>
                  <td className="px-4 py-3">
                    {r.inspection_id && r.project_id ? (
                      <Link href={adminRoutes.inspection(r.project_id, r.inspection_id)} className="text-accent-primary hover:text-telemetry-active">
                        {inspections.get(r.inspection_id) ?? "Inspección"}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="px-4 py-3 uppercase">{r.language ?? "—"}</td>
                  <td className="px-4 py-3">{(r.format && FORMAT_LABEL[r.format]) || r.format || "—"}</td>
                  <td className="tabular px-4 py-3 font-mono text-xs text-foreground-muted">{versionLabel(r.data_hash)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {total > DOWNLOADS_PAGE_SIZE && (
        <nav aria-label="Paginación" className="mt-4 flex items-center gap-4 text-sm">
          {page > 1 && (
            <Link href={qs(page - 1)} rel="prev" className="text-foreground-muted hover:text-foreground">
              ← Anteriores
            </Link>
          )}
          <span className="text-xs text-foreground-subtle">
            Página {page} de {pages} · {total} descargas
          </span>
          {page < pages && (
            <Link href={qs(page + 1)} rel="next" className="text-accent-primary hover:text-telemetry-active">
              Siguientes →
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
