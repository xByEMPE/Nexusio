import { TranslationEditor } from "@/components/reports/TranslationEditor";
import { versionLabel } from "@/components/reports/report-links";
import { formatMexicoDateTime } from "@/lib/reports/downloads-filters";
import { noteHash } from "@/lib/reports/hash";
import { createSessionClient } from "@/services/supabase/server";

const ORIGIN_LABEL: Record<string, string> = { dictionary: "diccionario", deepl: "DeepL", manual: "manual" };
const FORMAT_LABEL: Record<string, string> = { pdf: "PDF", xlsx: "Excel" };

/**
 * Secciones «Descargas del reporte» y «Traducciones» de la ficha admin. Todo se lee con la sesión del usuario:
 * la RLS limita el historial a los proyectos que lee y las traducciones a los daños que ve.
 */
export async function InspectionReportSections({ inspectionId }: { inspectionId: string }) {
  const sb = await createSessionClient();
  if (!sb) return null;

  const [downloads, reports, findings] = await Promise.all([
    sb
      .from("report_downloads")
      .select("id, user_id, language, format, data_hash, downloaded_at")
      .eq("inspection_id", inspectionId)
      .order("downloaded_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(20),
    sb.from("inspection_reports").select("language, format, data_hash").eq("inspection_id", inspectionId),
    sb
      .from("findings")
      .select("id, notes, created_at")
      .eq("inspection_id", inspectionId)
      .eq("status", "confirmed")
      .not("notes", "is", null)
      .order("created_at")
      .limit(500),
  ]);

  const withNotes = (findings.data ?? []).filter((f) => (f.notes ?? "").trim() !== "");
  const ids = withNotes.map((f) => f.id);
  const userIds = [...new Set((downloads.data ?? []).map((d) => d.user_id).filter((v): v is string => !!v))];
  const [translations, profiles] = await Promise.all([
    ids.length ? sb.from("finding_translations").select("finding_id, source_hash, text, origin").eq("language", "en").in("finding_id", ids) : Promise.resolve({ data: [] }),
    userIds.length ? sb.from("profiles").select("id, full_name, email").in("id", userIds) : Promise.resolve({ data: [] }),
  ]);
  const names = new Map((profiles.data ?? []).map((p) => [p.id, p.full_name?.trim() || p.email || "Usuario"]));
  const currentHash = new Map((reports.data ?? []).map((r) => [`${r.language}:${r.format}`, r.data_hash]));
  const byFinding = new Map((translations.data ?? []).map((t) => [t.finding_id, t]));

  return (
    <>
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

      <section className="panel mt-6 p-5">
        <h2 className="label-caps">Traducciones</h2>
        <p className="mt-1 text-xs text-foreground-subtle">Comentarios de los daños confirmados y su traducción al inglés en el reporte.</p>
        {withNotes.length === 0 ? (
          <p className="mt-3 text-sm text-foreground-muted">No hay daños confirmados con comentario.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border-subtle">
            {withNotes.map((f) => {
              const notes = (f.notes ?? "").trim();
              const t = byFinding.get(f.id);
              const fresh = t && t.source_hash === noteHash(notes) ? t : null;
              const state = fresh ? ORIGIN_LABEL[fresh.origin] ?? fresh.origin : t ? "desactualizada" : "sin traducir";
              return (
                <li key={f.id} className="grid gap-3 py-4 lg:grid-cols-2">
                  <div>
                    <div className="label-caps">Español</div>
                    <p className="mt-1 whitespace-pre-wrap text-sm">{notes}</p>
                    <div className="label-caps mt-3">Inglés vigente</div>
                    <p className="mt-1 whitespace-pre-wrap text-sm">{fresh ? fresh.text : <span className="text-foreground-muted">sin traducir</span>}</p>
                    <p className="mt-1 text-xs text-foreground-subtle">Origen: {state}</p>
                  </div>
                  {/* Con la huella en la key, el editor se reinicia si cambia el comentario o su traducción vigente. */}
                  <TranslationEditor key={`${f.id}:${fresh?.source_hash ?? ""}`} findingId={f.id} initialText={fresh?.text ?? ""} />
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
