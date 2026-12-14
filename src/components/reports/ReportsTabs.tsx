import Link from "next/link";
import { adminRoutes } from "@/lib/admin/routes";
import { cn } from "@/lib/cn";

const TABS = [
  { key: "descargas", href: adminRoutes.reports, label: "Descargas" },
  { key: "traducciones", href: adminRoutes.reportsTranslations, label: "Traducciones" },
  { key: "diccionario", href: adminRoutes.reportsGlossary, label: "Diccionario" },
  { key: "drones", href: adminRoutes.reportsDrones, label: "Drones" },
] as const;

/** Pestañas de la sección Reportes del panel. */
export function ReportsTabs({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <nav aria-label="Reportes" className="mb-6 flex gap-1 border-b border-border-subtle">
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.key === active ? "page" : undefined}
          className={cn(
            "-mb-px border-b-2 px-3 py-2 text-sm transition-colors",
            t.key === active ? "border-accent-primary text-foreground" : "border-transparent text-foreground-muted hover:text-foreground",
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
