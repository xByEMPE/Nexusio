import { versionLabel } from "@/components/reports/report-links";
import { formatMexicoDateTime } from "@/lib/reports/downloads-filters";
import { createSessionClient } from "@/services/supabase/server";

const FORMAT_LABEL: Record<string, string> = { pdf: "PDF", xlsx: "Excel" };

/**
 * Sección «Descargas del reporte» de la ficha admin, leída con la sesión del usuario: la RLS limita el historial a
 * los proyectos que lee. Las traducciones se editan en Reportes › Traducciones.
 */
export async function InspectionReportSections({ inspectionId }: { inspectionId: string }) {
  const sb = await createSessionClient();
  if (!sb) return null;

  const [downloads, reports] = await Promise.all([
    sb
      .from("report_downloads")
      .select("id, user_id, language, format, data_hash, downloaded_at")
      .eq("inspection_id", inspectionId)
      .order("downloaded_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(20),
    sb.from("inspection_reports").select("language, format, data_hash").eq("inspection_id", inspectionId),
  ]);

  const userIds = [...new Set((downloads.data ?? []).map((d) => d.user_id).filter((v): v is string => !!v))];
  const profiles = userIds.length ? await sb.from("profiles").select("id, full_name, email").in("id", userIds) : { data: [] };
  const names = new Map((profiles.data ?? []).map((p) => [p.id, p.full_name?.trim() || p.email || "Usuario"]));
  const currentHash = new Map((reports.data ?? []).map((r) => [`${r.language}:${r.format}`, r.data_hash]));

  return (
    <section className="panel mt-6 p-5">
      <h2 className="label-caps">Descargas del reporte</h2>
      {(downloads.data ?? []).length === 0 ? (
        <p className="mt-3 text-sm text-foreground-muted">Aún no hay descargas de esta inspección.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[36rem] text-left text-sm">
            <thead>
              <tr className="border-b border-border-subtle">
                {["Usuario", "Fecha y hora", "Idioma", "Formato", "Versión"].map((h) => (
                  <th key={h} scope="col" className="label-caps py-2 pr-4 font-normal">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {(downloads.data ?? []).map((d) => {
                const current = currentHash.get(`${d.language}:${d.format}`);
                const stale = Boolean(d.data_hash && current && d.data_hash !== current);
                return (
                  <tr key={d.id}>
                    <td className="py-2 pr-4">{(d.user_id && names.get(d.user_id)) || "—"}</td>
                    <td className="tabular whitespace-nowrap py-2 pr-4 text-xs text-foreground-muted">{formatMexicoDateTime(d.downloaded_at)}</td>
                    <td className="py-2 pr-4 uppercase">{d.language ?? "—"}</td>
                    <td className="py-2 pr-4">{(d.format && FORMAT_LABEL[d.format]) || d.format || "—"}</td>
                    <td className="py-2 pr-4 font-mono text-xs">
                      {versionLabel(d.data_hash)}
                      {stale && <span className="ml-2 rounded-[2px] border border-signal-caution/60 px-1.5 py-0.5 font-sans text-signal-caution">desactualizada</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
