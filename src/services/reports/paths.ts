import type { ReportFormat, ReportLanguage } from "@/lib/reports/types";

/** Bucket privado de los reportes generados (solo el service role lo lee y escribe). */
export const REPORTS_BUCKET = "inspection-reports";

/** Carpeta de los reportes de una inspección en el bucket: todas sus versiones (y huérfanos) viven aquí. */
export function reportFolder(projectId: string, inspectionId: string): string {
  return `${projectId}/${inspectionId}`;
}

/**
 * Ruta de UNA generación del reporte: `reporte-{lang}-{huella16}-{nonce}.{formato}`, con los primeros 16 hex de su
 * huella y un id de esa generación (`nonce`, 8 hex al azar). Una subida tardía, aunque sea de la misma huella (p. ej.
 * con imágenes fallidas), cae en su propia ruta y nunca pisa el archivo al que apunta la fila
 * (`inspection_reports.storage_path`); el orquestador borra la versión anterior al cambiar la fila, y lo que quede
 * huérfano se borra con la inspección.
 */
export function reportPath(
  projectId: string,
  inspectionId: string,
  lang: ReportLanguage,
  format: ReportFormat,
  hash: string,
  nonce: string,
): string {
  return `${reportFolder(projectId, inspectionId)}/reporte-${lang}-${hash.slice(0, 16)}-${nonce}.${format}`;
}
