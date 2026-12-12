"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { adminRoutes } from "@/lib/admin/routes";
import { cn } from "@/lib/cn";

type Item = { href: string; label: string; adminOnly?: boolean; requests?: boolean };

const ITEMS: Item[] = [
  { href: adminRoutes.clients, label: "Clientes" },
  { href: adminRoutes.projects, label: "Proyectos" },
  { href: adminRoutes.parks, label: "Parques", adminOnly: true },
  { href: adminRoutes.team, label: "Equipo NEXUS", adminOnly: true },
  { href: adminRoutes.requests, label: "Solicitudes", requests: true },
  { href: adminRoutes.changes, label: "Registro de cambios" },
];

/**
 * Menú superior del panel. `isAdmin` oculta a técnicos lo que es solo de admin (Parques, Equipo NEXUS);
 * `showRequests` muestra Solicitudes solo a quien pasa su control (correo en ADMIN_EMAILS).
 */
export function AdminNav({ isAdmin, showRequests }: { isAdmin: boolean; showRequests: boolean }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Panel" className="border-b border-border-subtle bg-surface-layer">
      <ul className="flex gap-1 overflow-x-auto px-4 py-2 md:px-6">
        {ITEMS.filter((i) => (isAdmin || !i.adminOnly) && (showRequests || !i.requests)).map((i) => {
          const active = pathname === i.href || pathname.startsWith(`${i.href}/`);
          return (
            <li key={i.href}>
              <Link
                href={i.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "block whitespace-nowrap rounded-[2px] px-3 py-1.5 text-xs transition-colors",
                  active ? "bg-accent-deep text-foreground" : "text-foreground-muted hover:text-foreground",
                )}
              >
                {i.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
