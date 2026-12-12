import { NexusMark, Wordmark } from "@/components/brand/NexusMark";
import { assertInspectionsEnabled } from "@/lib/inspections/flag";

// Contenido fijo; dinámica solo para que el interruptor de inspecciones se evalúe al servir, como en las demás.
export const dynamic = "force-dynamic";
export const metadata = { title: "Contraseña guardada" };

/** Fin del alta de un piloto de cliente: su cuenta es solo para la app de vuelo (la sesión web ya se cerró). */
export default function AppOnlyPage() {
  assertInspectionsEnabled();
  return (
    <main className="grid min-h-dvh place-items-center px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center justify-center gap-3">
          <NexusMark className="h-9 w-9" animated={false} spinning={false} />
          <Wordmark className="text-xl" />
        </div>
        <div className="panel p-6 sm:p-8">
          <h1 className="text-xl font-medium">Contraseña guardada</h1>
          <p className="mt-2 text-sm text-foreground-muted">
            Tu cuenta es para la app de vuelo Nexus. Inicia sesión allí con tu correo y la contraseña que acabas de crear.
          </p>
        </div>
      </div>
    </main>
  );
}
