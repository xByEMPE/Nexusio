"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { activeTab, type Tab } from "@/lib/admin/tabs";
import { cn } from "@/lib/cn";

export type { Tab };

/** Pestañas de una ficha (cliente, proyecto). La activa la decide `activeTab` (coincidencia más larga). */
export function TabNav({ tabs }: { tabs: Tab[] }) {
  const pathname = usePathname();
  const active = activeTab(pathname, tabs);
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
