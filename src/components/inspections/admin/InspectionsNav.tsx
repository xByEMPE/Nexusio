"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";

const ITEMS: { href: string; label: string; adminOnly?: boolean }[] = [
  { href: "/admin/inspecciones/organizaciones", label: "Organizaciones" },
  { href: "/admin/inspecciones/usuarios", label: "Usuarios" },
  { href: "/admin/inspecciones/sitios", label: "Sitios", adminOnly: true },
  { href: "/admin/inspecciones/proyectos", label: "Proyectos" },
  { href: "/admin/inspecciones/cambios", label: "Registro de cambios" },
];

/** `isAdmin` oculta a técnicos lo que es solo de admin (Sitios). */
export function InspectionsNav({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Inspecciones" className="border-b border-border-subtle bg-surface-layer">
      <ul className="flex gap-1 overflow-x-auto px-4 py-2 md:px-6">
        {ITEMS.filter((i) => isAdmin || !i.adminOnly).map((i) => {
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
