import Link from "next/link";
import { ReportsTabs } from "@/components/reports/ReportsTabs";
import { TranslationEditor } from "@/components/reports/TranslationEditor";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { createLogger } from "@/lib/observability/logger";
import { clampPage } from "@/lib/reports/downloads-filters";
import { noteHash } from "@/lib/reports/hash";
import { SEVERITY_COLORS, SEVERITY_DARK_TEXT } from "@/lib/reports/i18n";
import { parseTranslationFilters, type TranslationFilters } from "@/lib/reports/translation-state";
import { oneOrNull } from "@/services/inspections/viewer-data";
import { loadTranslationQueue, TRANSLATION_FINDINGS_CAP, TRANSLATIONS_PAGE_SIZE, type TranslationRow } from "@/services/reports/translation-queue";
import { createSessionClient } from "@/services/supabase/server";

const log = createLogger("api.request");

export const metadata = { title: "Traducciones de reportes" };
export const dynamic = "force-dynamic";

const FIELD =
  "w-full rounded-[2px] border border-border-strong bg-background-base px-3 py-2 text-sm text-foreground focus:border-accent-primary focus:outline-none focus:ring-1 focus:ring-accent-primary/50";

const ORIGIN_LABEL: Record<string, string> = { dictionary: "diccionario", deepl: "DeepL", manual: "manual" };
/** Texto oscuro de las categorías claras (el mismo del reporte). */
const INK = "#0B0D12";

const collator = new Intl.Collator("es", { numeric: true, sensitivity: "base" });
const dayFormat = new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeZone: "America/Mexico_City" });

/** «Pala A · PS · Nº 3» (sin pala o sin cara, lo que haya). */
const damageLabel = (r: TranslationRow) => [r.blade ? `Pala ${r.blade}` : "Sin pala", r.face, `Nº ${r.number}`].filter(Boolean).join(" · ");

export default async function ReportTranslationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  assertInspectionsEnabled();
  await requireStaff();
  const sb = await createSessionClient();
  const parsed = parseTranslationFilters(await searchParams);

  // Todo con la sesión: la RLS deja a cada técnico solo sus proyectos (y sus daños y traducciones).
  let projects: { id: string; name: string }[] = [];
  let inspections: { id: string; label: string }[] = [];
  let filters: TranslationFilters = { status: parsed.status, page: parsed.page };
  let queue: Awaited<ReturnType<typeof loadTranslationQueue>> = { rows: [], total: 0, capped: false };
  let loadError = false;

  if (!sb) {
    // Sin cliente de sesión no hay cola: es un error, no una cola vacía.
    loadError = true;
  } else {
    // Proyectos que lee la sesión con al menos una inspección de palas aprobada.
    const withApproved = () =>
      sb
        .from("projects")
        .select("id, name, inspections!inner(id)")
        .eq("inspections.kind", "wind_blade")
        .eq("inspections.status", "approved")
        .is("inspections.deleting_at", null)
        .limit(1, { referencedTable: "inspections" });
    const [proj, insp] = await Promise.all([
      withApproved().order("name").limit(500),
      parsed.projectId
        ? sb
            .from("inspections")
            .select("id, inspected_at, created_at, assets(name, sites(name))")
            .eq("project_id", parsed.projectId)
            .eq("kind", "wind_blade")
            .eq("status", "approved")
            .is("deleting_at", null)
            .order("inspected_at", { ascending: false, nullsFirst: false })
            .limit(1000)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (proj.error || insp.error) loadError = true;
    projects = (proj.data ?? []).map((p) => ({ id: p.id, name: p.name }));
    // Un proyecto elegido que quedó fuera de las 500 opciones se busca aparte, con los mismos filtros: si la sesión
    // lo lee, se agrega a las opciones; si no, se ignora.
    if (!proj.error && parsed.projectId && !projects.some((p) => p.id === parsed.projectId)) {
      const extra = await withApproved().eq("id", parsed.projectId).maybeSingle();
      if (extra.error) loadError = true;
      else if (extra.data) projects = [...projects, { id: extra.data.id, name: extra.data.name }].sort((a, b) => collator.compare(a.name, b.name));
    }
    inspections = (insp.data ?? [])
      .map((i) => {
        const asset = oneOrNull(i.assets);
        const park = oneOrNull(asset?.sites)?.name ?? "";
        const turbine = asset?.name ?? "";
        const date = dayFormat.format(new Date(i.inspected_at ?? i.created_at));
        return { id: i.id, park, turbine, label: [park, turbine, date].filter(Boolean).join(" · ") };
      })
      .sort((a, b) => collator.compare(a.park, b.park) || collator.compare(a.turbine, b.turbine))
      .map(({ id, label }) => ({ id, label }));

    // Un proyecto o una inspección fuera de las opciones (otro proyecto, sin permiso) no filtra.
    const projectId = projects.some((p) => p.id === parsed.projectId) ? parsed.projectId : undefined;
    const inspectionId = projectId && inspections.some((i) => i.id === parsed.inspectionId) ? parsed.inspectionId : undefined;
    filters = { projectId, inspectionId, status: parsed.status, page: parsed.page };
    if (!projectId) inspections = [];

    if (!loadError) {
      try {
        queue = await loadTranslationQueue(sb, filters);
      } catch (e) {
        log.error("translations.queue_failed", { message: e instanceof Error ? e.message : String(e) });
        loadError = true;
      }
    }
  }

  const { rows, total, capped } = queue;
  const page = clampPage(filters.page, total, TRANSLATIONS_PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(total / TRANSLATIONS_PAGE_SIZE));
  const qs = (n: number) => {
    const p = new URLSearchParams();
    if (filters.projectId) p.set("proyecto", filters.projectId);
    if (filters.inspectionId) p.set("inspeccion", filters.inspectionId);
    if (filters.status === "all") p.set("estado", "todas");
    if (n > 1) p.set("pagina", String(n));
    const s = p.toString();
    return s ? `${adminRoutes.reportsTranslations}?${s}` : adminRoutes.reportsTranslations;
  };
  const hasFilters = Boolean(filters.projectId || filters.status === "all");

  return (
    <div>
      <h1 className="text-2xl font-medium">Reportes</h1>
      <p className="mt-1 mb-4 max-w-3xl text-sm text-foreground-muted">
        Comentarios de los daños confirmados en inspecciones de palas aprobadas y su traducción al inglés en el reporte. Solo lo ve el personal de NEXUS; un técnico ve únicamente sus proyectos.
      </p>
      <ReportsTabs active="traducciones" />

      <form method="get" className="panel grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Filtros de traducciones">
        <label className="flex flex-col gap-1.5">
          <span className="label-caps">Proyecto</span>
          <select name="proyecto" defaultValue={filters.projectId ?? ""} className={FIELD}>
            <option value="">Todos</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {filters.projectId && (
          <label className="flex flex-col gap-1.5">
            <span className="label-caps">Inspección</span>
            <select name="inspeccion" defaultValue={filters.inspectionId ?? ""} className={FIELD}>
              <option value="">Todas</option>
              {inspections.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1.5">
          <span className="label-caps">Estado</span>
          <select name="estado" defaultValue={filters.status === "all" ? "todas" : "pendientes"} className={FIELD}>
            <option value="pendientes">Pendientes</option>
            <option value="todas">Todas</option>
          </select>
        </label>
        <div className="flex items-center gap-3 sm:col-span-2 lg:col-span-3">
          <button type="submit" className="rounded-[2px] bg-accent-button px-4 py-2 text-sm font-medium text-on-accent hover:bg-telemetry-active hover:text-background-base">
            Filtrar
          </button>
          {hasFilters && (
            <Link href={adminRoutes.reportsTranslations} className="text-xs text-foreground-muted hover:text-foreground">
              Limpiar filtros
            </Link>
          )}
          <span className="text-xs text-foreground-subtle">Pendientes: sin traducir o con la traducción desactualizada.</span>
        </div>
      </form>

      {loadError && (
        <p role="alert" className="mt-6 text-sm text-signal-critical">
          No se pudieron cargar las traducciones.
        </p>
      )}
      {capped && (
        <p role="status" className="mt-6 text-sm text-signal-caution">
          {capped === "inspections"
            ? filters.projectId
              ? "Hay más de 1000 inspecciones aprobadas en este proyecto: filtra por inspección para ver todas."
              : "Hay más de 1000 inspecciones aprobadas: filtra por proyecto para ver todas."
            : filters.projectId
              ? `Hay más de ${TRANSLATION_FINDINGS_CAP} daños en este proyecto: filtra por inspección para ver todos.`
              : `Hay más de ${TRANSLATION_FINDINGS_CAP} daños: filtra por proyecto para ver todos.`}
        </p>
      )}
      {!loadError && rows.length === 0 && (
        <div className="panel mt-6 p-6 text-sm text-foreground-muted">
          {filters.status === "pending" ? "No hay traducciones pendientes." : "No hay daños confirmados con comentario."}
        </div>
      )}
      {rows.length > 0 && (
        <ul className="panel mt-6 divide-y divide-border-subtle" aria-label="Comentarios por traducir">
          {rows.map((r) => (
            <li key={r.findingId} className="grid gap-4 p-5 lg:grid-cols-2">
              <div className="min-w-0">
                <p className="text-xs text-foreground-muted">
                  {r.projectName || "—"} ·{" "}
                  <Link href={adminRoutes.inspection(r.projectId, r.inspectionId)} className="text-accent-primary hover:text-telemetry-active">
                    {[r.parkName, r.turbineName].filter(Boolean).join(" · ") || "Inspección"}
                  </Link>
                </p>
                <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{damageLabel(r)}</span>
                  <span className="text-foreground-muted">{r.typeLabel || "Daño"}</span>
                  <span
                    className="tabular rounded-[2px] px-1.5 py-0.5 text-xs font-medium"
                    style={{ backgroundColor: SEVERITY_COLORS[r.severity], color: SEVERITY_DARK_TEXT[r.severity] ? INK : "#FFFFFF" }}
                  >
                    Cat {r.severity}
                  </span>
                </p>
                <div className="label-caps mt-3">Español</div>
                <p className="mt-1 whitespace-pre-wrap text-sm">{r.notes}</p>
                <div className="label-caps mt-3">Inglés vigente</div>
                {r.state.kind === "fresh" ? (
                  <>
                    <p className="mt-1 whitespace-pre-wrap text-sm">{r.state.text}</p>
                    <p className="mt-1 text-xs text-foreground-subtle">Origen: {(r.state.origin && ORIGIN_LABEL[r.state.origin]) || r.state.origin}</p>
                  </>
                ) : (
                  <p className={r.state.kind === "stale" ? "mt-1 text-sm text-signal-caution" : "mt-1 text-sm text-foreground-muted"}>
                    {r.state.kind === "stale" ? "desactualizada" : "sin traducir"}
                  </p>
                )}
              </div>
              {/* Con la huella en la key, el editor se reinicia si cambia el comentario o su traducción vigente. */}
              <TranslationEditor
                key={`${r.findingId}:${r.state.kind === "fresh" ? noteHash(r.notes) : ""}`}
                findingId={r.findingId}
                initialText={r.state.text ?? ""}
              />
            </li>
          ))}
        </ul>
      )}

      {total > TRANSLATIONS_PAGE_SIZE && (
        <nav aria-label="Paginación" className="mt-4 flex items-center gap-4 text-sm">
          {page > 1 && (
            <Link href={qs(page - 1)} rel="prev" className="text-foreground-muted hover:text-foreground">
              ← Anteriores
            </Link>
          )}
          <span className="text-xs text-foreground-subtle">
            Página {page} de {pages} · {total} comentarios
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
