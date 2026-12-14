/**
 * Rutas del panel de administración (centrado en el cliente). Única fuente de las URL del panel:
 * páginas, enlaces y `revalidatePath` las toman de aquí.
 */

export type ClientTab = "proyectos" | "licencias" | "personal" | "equipos" | "accesos";
export type ProjectTab = "inspecciones" | "licencia" | "pilotos";

const withTab = (base: string, tab?: string) => (tab ? `${base}/${tab}` : base);

export const adminRoutes = {
  clients: "/admin/clientes",
  client: (id: string, tab?: ClientTab) => withTab(`/admin/clientes/${id}`, tab),
  projects: "/admin/proyectos",
  project: (id: string, tab?: ProjectTab) => withTab(`/admin/proyectos/${id}`, tab),
  inspection: (projectId: string, inspectionId: string) => `/admin/proyectos/${projectId}/inspecciones/${inspectionId}`,
  parks: "/admin/parques",
  park: (id: string) => `/admin/parques/${id}`,
  team: "/admin/equipo",
  changes: "/admin/cambios",
  requests: "/admin/solicitudes",
  reports: "/admin/reportes",
  reportsTranslations: "/admin/reportes/traducciones",
  reportsGlossary: "/admin/reportes/diccionario",
  reportsDrones: "/admin/reportes/drones",
} as const;

/**
 * Rutas viejas del panel (`/admin/inspecciones/...`) → su equivalente nuevo. Permanentes (308).
 * Las consume `redirects()` de `next.config.ts`; la consulta (`?org=…`, `?tab=…`) se conserva sola.
 */
export const LEGACY_ADMIN_REDIRECTS: { source: string; destination: string; permanent: true }[] = [
  { source: "/admin/inspecciones", destination: adminRoutes.clients, permanent: true },
  { source: "/admin/inspecciones/organizaciones/:path*", destination: `${adminRoutes.clients}/:path*`, permanent: true },
  { source: "/admin/inspecciones/proyectos/:path*", destination: `${adminRoutes.projects}/:path*`, permanent: true },
  { source: "/admin/inspecciones/sitios/:path*", destination: `${adminRoutes.parks}/:path*`, permanent: true },
  { source: "/admin/inspecciones/usuarios", destination: adminRoutes.team, permanent: true },
  { source: "/admin/inspecciones/cambios", destination: adminRoutes.changes, permanent: true },
];
