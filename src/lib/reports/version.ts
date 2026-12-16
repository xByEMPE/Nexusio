/**
 * Versión de la plantilla del reporte. Subirla invalida todos los reportes guardados. Tras el primer despliegue a
 * producción, todo cambio de textos (i18n.ts), maquetación (pdf/, xlsx.ts) o parámetros de imagen
 * (services/reports/images.ts) exige subirla: la huella solo mira los datos, no el código que los dibuja.
 */
export const REPORT_TEMPLATE_VERSION = 4; // 4: el Excel lleva la foto recortada de cada daño (columna «Foto»).
