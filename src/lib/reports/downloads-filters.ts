export const DOWNLOADS_PAGE_SIZE = 50;

export type DownloadFilters = { project?: string; user?: string; from?: string; to?: string; page: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

function validDay(v: string | undefined): string | undefined {
  if (!v || !DAY.test(v)) return undefined;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? undefined : v;
}

/** Lee `searchParams` del registro de descargas; todo valor inválido se ignora. */
export function parseDownloadFilters(sp: Record<string, string | string[] | undefined>): DownloadFilters {
  const project = first(sp.proyecto);
  const user = first(sp.usuario);
  const n = Number(first(sp.pagina));
  return {
    project: project && UUID.test(project) ? project : undefined,
    user: user && UUID.test(user) ? user : undefined,
    from: validDay(first(sp.desde)),
    to: validDay(first(sp.hasta)),
    page: Number.isInteger(n) && n >= 1 && n <= 100000 ? n : 1,
  };
}

/** Página pedida acotada a la última que existe (1 si no hay filas): un `?pagina` fuera de rango no deja sin salida. */
export function clampPage(page: number, total: number, size: number): number {
  return Math.min(page, Math.max(1, Math.ceil(total / size)));
}

/** Fecha y hora en la Ciudad de México (es-MX). */
export function formatMexicoDateTime(iso: string): string {
  return new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Mexico_City" }).format(new Date(iso));
}
