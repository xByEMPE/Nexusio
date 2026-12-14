import { DroneForm } from "@/components/reports/ReportAdminForms";
import { ReportsTabs } from "@/components/reports/ReportsTabs";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { createSessionClient } from "@/services/supabase/server";

export const metadata = { title: "Drones de reportes" };
export const dynamic = "force-dynamic";

export default async function DronesPage() {
  assertInspectionsEnabled();
  await requireStaff();
  const sb = await createSessionClient();
  const { data, error } = sb
    ? await sb
        .from("drone_models")
        .select("id, name, manufacturer, sensor, resolution_mp, aperture, shutter, focal, notes_es, notes_en")
        .order("name")
        .limit(500)
    : { data: null, error: null };

  return (
    <div>
      <h1 className="text-2xl font-medium">Reportes</h1>
      <p className="mt-1 mb-4 max-w-3xl text-sm text-foreground-muted">
        Catálogo de drones: la ficha técnica aparece en el reporte cuando el dron de la inspección se eligió de esta lista. Al cambiar un nombre se actualizan los proyectos e inspecciones que lo usan.
      </p>
      <ReportsTabs active="drones" />
      <section className="panel p-5">
        <h2 className="label-caps mb-3">Nuevo dron</h2>
        <DroneForm />
      </section>
      {error && (
        <p role="alert" className="mt-6 text-sm text-signal-critical">
          No se pudo cargar el catálogo.
        </p>
      )}
      <section className="panel mt-6 divide-y divide-border-subtle">
        {(data ?? []).length === 0 && <p className="p-5 text-sm text-foreground-muted">No hay drones registrados.</p>}
        {(data ?? []).map((d) => (
          <div key={d.id} className="p-5">
            <DroneForm drone={d} />
          </div>
        ))}
      </section>
    </div>
  );
}
