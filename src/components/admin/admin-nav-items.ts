import { adminRoutes } from "@/lib/admin/routes";

/** `adminOnly`: solo `platformRole === "admin"`. `ownerOnly`: solo el dueño (correo en ADMIN_EMAILS). */
export type NavItem = { href: string; label: string; adminOnly?: boolean; ownerOnly?: boolean };

const ITEMS: NavItem[] = [
  { href: adminRoutes.clients, label: "Clientes" },
  { href: adminRoutes.projects, label: "Proyectos" },
  { href: adminRoutes.parks, label: "Parques", adminOnly: true },
  { href: adminRoutes.team, label: "Equipo NEXUS", adminOnly: true },
  { href: adminRoutes.reports, label: "Reportes" },
  { href: adminRoutes.requests, label: "Solicitudes", ownerOnly: true },
  { href: adminRoutes.changes, label: "Registro de cambios", ownerOnly: true },
];

/** Pestañas del panel que ve cada quien: `showRequests` es el mismo control de Solicitudes (`isAdminEmail`). */
export function visibleNavItems(isAdmin: boolean, showRequests: boolean): NavItem[] {
  return ITEMS.filter((i) => (isAdmin || !i.adminOnly) && (showRequests || !i.ownerOnly));
}
