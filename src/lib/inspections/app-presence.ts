export type AppPresence = { app_last_seen_at: string | null; app_version: string | null; app_device: string | null };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** «Hace 25 min», «Hace 2 h», «Hace 3 días», «Hace 2 meses», «Hace más de un año». Una fecha futura (reloj adelantado) cuenta como «Hace 1 min». */
function sinceLabel(seenAt: Date, now: Date): string {
  const ms = Math.max(0, now.getTime() - seenAt.getTime());
  if (ms < HOUR) return `Hace ${Math.max(1, Math.floor(ms / MINUTE))} min`;
  if (ms < DAY) return `Hace ${Math.floor(ms / HOUR)} h`;
  const days = Math.floor(ms / DAY);
  if (days < 30) return `Hace ${days} ${days === 1 ? "día" : "días"}`;
  if (days < 365) {
    const months = Math.floor(days / 30);
    return `Hace ${months} ${months === 1 ? "mes" : "meses"}`;
  }
  return "Hace más de un año";
}

/**
 * Columna «App» de Personal: «Hace 2 h · v4.1 · Pixel 7», o «Sin uso» si nunca entró a la app.
 * La versión y el equipo (y la hora, si no se puede leer) se omiten si faltan, sin separadores sueltos.
 */
export function appPresenceLabel(p: AppPresence, now: Date): string {
  if (p.app_last_seen_at === null) return "Sin uso";
  const seenAt = new Date(p.app_last_seen_at);
  const since = Number.isNaN(seenAt.getTime()) ? null : sinceLabel(seenAt, now);
  const version = p.app_version?.trim();
  const device = p.app_device?.trim();
  const parts = [since, version ? (/^v/i.test(version) ? version : `v${version}`) : null, device || null].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "Uso sin fecha";
}
