"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";

export type Tab = { href: string; label: string };

const matches = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/**
 * Pestañas de una ficha (cliente, proyecto). Activa la pestaña cuyo `href` coincide con la ruta
 * de forma más larga, para que la pestaña base («Resumen») no quede activa en sus hermanas.
 */
export function TabNav({ tabs }: { tabs: Tab[] }) {
  const pathname = usePathname();
  const active = tabs
    .filter((t) => matches(pathname, t.href))
    .reduce<Tab | undefined>((best, t) => (!best || t.href.length > best.href.length ? t : best), undefined);
  return (
    <nav aria-label="Secciones" className="mt-6 border-b border-border-subtle">
      <ul className="flex gap-1 overflow-x-auto pb-2">
        {tabs.map((t) => {
          const isActive = active?.href === t.href;
          return (
            <li key={t.href}>
              <Link
                href={t.href}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "block whitespace-nowrap rounded-[2px] px-3 py-1.5 text-xs transition-colors",
                  isActive ? "bg-accent-deep text-foreground" : "text-foreground-muted hover:text-foreground",
                )}
              >
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
