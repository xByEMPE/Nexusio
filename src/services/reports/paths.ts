import type { ReportFormat, ReportLanguage } from "@/lib/reports/types";

/** Bucket privado de los reportes generados (solo el service role lo lee y escribe). */
export const REPORTS_BUCKET = "inspection-reports";

/** Idiomas y formatos de un reporte: cada inspección tiene como mucho estos 4 archivos. */
export const REPORT_VARIANTS: { lang: ReportLanguage; format: ReportFormat }[] = [
  { lang: "es", format: "pdf" },
  { lang: "es", format: "xlsx" },
  { lang: "en", format: "pdf" },
  { lang: "en", format: "xlsx" },
];

/** Ruta fija del archivo en el bucket: cada generación reemplaza a la anterior. */
export function reportPath(projectId: string, inspectionId: string, lang: ReportLanguage, format: ReportFormat): string {
  return `${projectId}/${inspectionId}/reporte-${lang}.${format}`;
}
