import { GlossaryForm } from "@/components/reports/ReportAdminForms";
import { ReportsTabs } from "@/components/reports/ReportsTabs";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { createSessionClient } from "@/services/supabase/server";

export const metadata = { title: "Diccionario de reportes" };
export const dynamic = "force-dynamic";

export default async function GlossaryPage() {
  assertInspectionsEnabled();
  await requireStaff();
  const sb = await createSessionClient();
  const { data, error } = sb
    ? await sb.from("translation_glossary").select("id, source_es, target_en, kind").order("kind").order("source_es").limit(1000)
    : { data: null, error: null };

  return (
    <div>
      <h1 className="text-2xl font-medium">Reportes</h1>
      <p className="mt-1 mb-4 max-w-3xl text-sm text-foreground-muted">
        Diccionario español → inglés de los comentarios. Una frase se usa cuando el comentario completo coincide; un término se aplica dentro de la traducción automática.
      </p>
      <ReportsTabs active="diccionario" />
      <section className="panel p-5">
        <h2 className="label-caps mb-3">Nueva entrada</h2>
        <GlossaryForm />
      </section>
      {error && (
        <p role="alert" className="mt-6 text-sm text-signal-critical">
          No se pudo cargar el diccionario.
        </p>
      )}
      <section className="panel mt-6 divide-y divide-border-subtle">
        {(data ?? []).length === 0 && <p className="p-5 text-sm text-foreground-muted">El diccionario está vacío.</p>}
        {(data ?? []).map((g) => (
          <div key={g.id} className="p-4">
            <GlossaryForm entry={{ id: g.id, source_es: g.source_es, target_en: g.target_en, kind: g.kind === "phrase" ? "phrase" : "term" }} />
          </div>
        ))}
      </section>
    </div>
  );
}
