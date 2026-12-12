import Link from "next/link";
import { ServiceModeSelect } from "@/components/admin/ServiceModeSelect";
import { TextInput } from "@/components/assessment/fields";
import { ActionForm } from "@/components/inspections/admin/ActionForm";
import { getClientOverview } from "@/lib/admin/client-data";
import { SERVICE_MODE_LABEL } from "@/lib/admin/labels";
import { adminRoutes } from "@/lib/admin/routes";
import { requireStaff } from "@/lib/auth/viewer";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";
import { createSessionClient } from "@/services/supabase/server";
import { createOrganization } from "@/app/admin/_actions/organizations";

const plural = (n: number) => `${n} ${n === 1 ? "proyecto" : "proyectos"}`;
const credit = (n: number) => `${n} ${n === 1 ? "crédito disponible" : "créditos disponibles"}`;

export const metadata = { title: "Clientes" };

export default async function ClientsPage() {
  assertInspectionsEnabled();
  const viewer = await requireStaff();
  const isAdmin = viewer.platformRole === "admin";
  const sb = await createSessionClient();
  const { data, error } = sb
    ? await sb.from("organizations").select("id, name, slug, service_mode, projects(count)").order("name")
    : { data: null, error: { message: "sin cliente" } };
  // Créditos por cliente: una RPC de admin por fila (la RPC rechaza a técnicos, así que solo para admin).
  const credits = new Map<string, number>();
  let creditsFailed = false;
  if (isAdmin && data) {
    const results = await Promise.all(data.map((o) => getClientOverview(o.id)));
    data.forEach((o, i) => {
      const r = results[i];
      if (r?.status === "ok") credits.set(o.id, r.data.totals.available_active);
      else creditsFailed = true;
    });
  }

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_22rem]">
      <section>
        <h1 className="text-2xl font-medium">Clientes</h1>
        {error && <p className="mt-4 text-sm text-signal-critical">No fue posible cargar los clientes.</p>}
        {creditsFailed && (
          <p className="mt-4 text-sm text-signal-critical">No fue posible cargar los créditos de algunos clientes.</p>
        )}
        {data && data.length === 0 && (
          <div className="panel mt-6 p-10 text-center text-sm text-foreground-muted">
            {isAdmin ? "Aún no hay clientes." : "Tu cuenta no administra clientes."}
          </div>
        )}
        {data && data.length > 0 && (
          <ul className="panel mt-6 divide-y divide-border-subtle">
            {data.map((o) => (
              <li key={o.id}>
                <Link href={adminRoutes.client(o.id)} className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-surface-raised">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{o.name}</div>
                    <div className="text-xs text-foreground-subtle">
                      <span className="font-mono">{o.slug}</span> · {SERVICE_MODE_LABEL[o.service_mode]}
                    </div>
                  </div>
                  <div className="tabular flex flex-col items-end whitespace-nowrap text-xs text-foreground-muted">
                    <span>{plural(o.projects[0]?.count ?? 0)}</span>
                    {credits.has(o.id) && <span>{credit(credits.get(o.id) ?? 0)}</span>}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {isAdmin && (
        <aside className="panel h-fit p-5">
          <h2 className="label-caps">Nuevo cliente</h2>
          <ActionForm action={createOrganization} submitLabel="Crear" successMessage="Cliente creado." className="mt-4 flex flex-col gap-4">
            <label className="flex flex-col gap-2">
              <span className="label-caps">Nombre</span>
              <TextInput name="name" required minLength={2} maxLength={120} />
            </label>
            <label className="flex flex-col gap-2">
              <span className="label-caps">Identificador</span>
              <TextInput name="slug" required pattern="[a-z0-9\-]{2,60}" placeholder="cliente-c" />
              <span className="text-xs text-foreground-subtle">Minúsculas, números y guiones.</span>
            </label>
            <ServiceModeSelect />
          </ActionForm>
        </aside>
      )}
    </div>
  );
}
