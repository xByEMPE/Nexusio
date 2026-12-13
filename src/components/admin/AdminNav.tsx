"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import { visibleNavItems } from "./admin-nav-items";

/**
 * Menú superior del panel. `isAdmin` oculta a técnicos lo que es solo de admin (Parques, Equipo NEXUS);
 * `showRequests` muestra Solicitudes y Registro de cambios solo a quien pasa su control (correo en ADMIN_EMAILS).
 */
export function AdminNav({ isAdmin, showRequests }: { isAdmin: boolean; showRequests: boolean }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Panel" className="border-b border-border-subtle bg-surface-layer">
      <ul className="flex gap-1 overflow-x-auto px-4 py-2 md:px-6">
        {visibleNavItems(isAdmin, showRequests).map((i) => {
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
