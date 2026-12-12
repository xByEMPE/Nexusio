import Link from "next/link";
import { NexusMark, Wordmark } from "@/components/brand/NexusMark";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { portalSignOut } from "@/app/portal/actions";
import { cn } from "@/lib/cn";

/**
 * Cabecera del portal. `nav` (opcional) se muestra como fila de enlaces debajo; `active` es el `href`
 * de la sección actual y se marca con `aria-current="page"`. Sin `nav` (o vacío) no hay fila.
 */
export function PortalHeader({
  email,
  nav,
  active,
}: {
  email: string | undefined;
  nav?: { href: string; label: string }[];
  active?: string;
}) {
  return (
    <header className="border-b border-border-subtle bg-surface-layer">
      <div className="flex h-16 items-center justify-between gap-4 px-4 md:px-6">
        <Link href="/portal" className="flex items-center gap-3">
          <NexusMark className="h-7 w-7" animated={false} spinning={false} />
          <Wordmark className="hidden text-lg sm:inline" />
          <span className="font-mono text-2xs uppercase tracking-label text-foreground-subtle">Portal de clientes</span>
        </Link>
        <div className="flex items-center gap-2">
          <span className="hidden text-xs text-foreground-subtle md:inline">{email}</span>
          <ThemeToggle />
          <form action={portalSignOut}>
            <button
              type="submit"
              className="h-9 rounded-[2px] border border-border-subtle px-3 text-xs text-foreground-muted hover:border-foreground/40 hover:text-foreground"
            >
              Salir
            </button>
          </form>
        </div>
      </div>
      {nav && nav.length > 0 && (
        <nav aria-label="Secciones del portal" className="px-4 md:px-6">
          <ul className="flex gap-1 overflow-x-auto pb-2">
            {nav.map((item) => {
              const isActive = item.href === active;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={isActive ? "page" : undefined}
                    className={cn(
                      "block whitespace-nowrap rounded-[2px] px-3 py-1.5 text-xs transition-colors",
                      isActive ? "bg-accent-deep text-foreground" : "text-foreground-muted hover:text-foreground",
                    )}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      )}
    </header>
  );
}
