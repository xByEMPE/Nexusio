import { SITE } from "./seo";

export type SiteRedirect = {
  source: string;
  destination: string;
  permanent: true;
  has?: { type: "host"; value: string }[];
};

/**
 * Redirecciones del sitio público (las usa next.config.ts; se fijan al compilar, con SITE_URL de ese momento).
 * - La versión con www sirve el mismo sitio: se unifica en el dominio principal (evita duplicados en Google).
 *   Si el dominio principal ya es www, no hay regla (sería un bucle).
 * - Rutas de «servicios» sin página propia (aparecían como 404 en Search Console): van a la sección del inicio.
 */
export function siteRedirects(siteUrl: string = SITE.url): SiteRedirect[] {
  const origin = siteUrl.replace(/\/$/, "");
  const host = new URL(origin).hostname;
  const www: SiteRedirect[] = host.startsWith("www.")
    ? []
    : [{ source: "/:path*", has: [{ type: "host", value: `www.${host}` }], destination: `${origin}/:path*`, permanent: true }];
  return [
    ...www,
    { source: "/servicios", destination: "/#servicios", permanent: true },
    { source: "/en/services", destination: "/en#servicios", permanent: true },
  ];
}
