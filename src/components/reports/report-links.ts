import type { ReportFormat, ReportLanguage } from "@/lib/reports/types";

export function reportUrl(inspectionId: string, lang: ReportLanguage, format: ReportFormat): string {
  return `/api/reportes/${inspectionId}?lang=${lang}&format=${format}`;
}

/** «Versión» de un reporte: 6 primeros caracteres de la huella en mayúsculas, como el final del ID de reporte. */
export function versionLabel(hash: string | null | undefined): string {
  return hash ? hash.slice(0, 6).toUpperCase() : "—";
}

export function unconfirmedNotice(n: number): string | null {
  if (!Number.isFinite(n) || n <= 0) return null;
  return n === 1
    ? "1 daño sin confirmar no aparecerá en el reporte."
    : `${n} daños sin confirmar no aparecerán en el reporte.`;
}

/** Nombre de archivo de un Content-Disposition: filename* (UTF-8), luego filename, luego el valor por defecto. */
export function filenameFromContentDisposition(header: string | null | undefined, fallback = "Reporte.pdf"): string {
  if (!header) return fallback;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)'[^']*'([^;]+)/i.exec(header);
  if (star) {
    try {
      const v = decodeURIComponent((star[1] ?? "").trim());
      if (v) return v;
    } catch {
      // codificación inválida: probar filename
    }
  }
  const quoted = /(?:^|[;\s])filename\s*=\s*"([^"]+)"/i.exec(header);
  if (quoted?.[1]) return quoted[1];
  const bare = /(?:^|[;\s])filename\s*=\s*([^;\s]+)/i.exec(header);
  if (bare?.[1]) return bare[1];
  return fallback;
}
