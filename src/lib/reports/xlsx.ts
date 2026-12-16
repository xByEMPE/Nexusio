import ExcelJS from "exceljs";
import { fill, REPORT_TEXT, SEVERITY_COLORS, SEVERITY_DARK_TEXT, type ReportText } from "./i18n";
import { bladeLabel, droneName, orDash, radiusRange, turbineModel, unassignedCount, userText } from "./pdf/format";
import type { DamageEntry, ReportModel, XlsxCrops } from "./types";

/**
 * Protección contra inyección de fórmulas: todo texto que empiece con `=`, `+`, `-`, `@`, tabulador o CR
 * se escribe con `'` delante. Se aplica a TODA celda de texto de ambas hojas; los números (conteos,
 * radio, coordenadas) van como celdas numéricas y no pasan por aquí.
 */
export function safeText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/**
 * Guard antes Y después de normalizar: antes, para que tab/CR queden marcados; después, porque quitar
 * controles (p. ej. «\u0000=cmd» → «=cmd») puede dejar un inicio peligroso. Idempotente si ya empieza con `'`.
 */
const cellText = (v: string) => safeText(userText(safeText(v)));

/** Texto oscuro sobre las categorías claras (SEVERITY_DARK_TEXT), blanco sobre el resto. */
const onSeverityArgb = (sev: 1 | 2 | 3 | 4 | 5) => (SEVERITY_DARK_TEXT[sev] ? "FF0B0D12" : "FFFFFFFF");
const argb = (hex: string) => `FF${hex.replace("#", "").toUpperCase()}`;

function commentText(entry: DamageEntry, t: ReportText): string {
  if (entry.comment.trim() === "") return "";
  return entry.commentUntranslated ? `${entry.comment} ${t.labels.untranslated}` : entry.comment;
}

function buildSummary(ws: ExcelJS.Worksheet, model: ReportModel, t: ReportText) {
  ws.columns = [{ width: 28 }, { width: 38 }, { width: 18 }];
  const text = (label: string, value: string) => ws.addRow([cellText(label), cellText(value)]);
  const count = (label: string, n: number) => ws.addRow([cellText(label), n]);

  text(t.cover.reportCode, model.reportCode);
  text(t.cover.park, model.park.name);
  text(t.cover.turbine, orDash(model.turbine.name));
  text(t.cover.model, turbineModel(model));
  // Coordenadas: dos celdas numéricas (latitud, longitud) para no tocar negativos con el guard.
  const { lat, lon } = model.turbine;
  if (lat !== null && lon !== null) ws.addRow([cellText(t.cover.coords), lat, lon]);
  else text(t.cover.coords, "—");
  text(t.cover.inspectionDate, model.inspectionDate);
  // Fecha de generación con su propio nombre: en el PDF «Fecha del reporte» es la fecha de inspección.
  text(t.xlsx.generatedAt, model.generatedAt);
  text(t.equipment.drone, model.drone ? droneName(model.drone) : "—");
  count(t.summary.totalDamages, model.totals.all);
  for (const sev of [5, 4, 3, 2, 1] as const) {
    count(fill(t.labels.categoryNamed, { cat: sev, name: t.categories[sev].name }), model.totals.bySeverity[sev]);
  }
  for (const b of ["A", "B", "C"] as const) count(bladeLabel(b, t), model.totals.byBlade[b]);
  const none = unassignedCount(model);
  if (none > 0) count(t.labels.noBlade, none);

  ws.getColumn(1).font = { bold: true };
  ws.getColumn(2).alignment = { horizontal: "left", vertical: "top" };
}

/** Columna «Foto»: ancho en caracteres y su equivalente en px (7 px por carácter; el ancho ya incluye el relleno). */
const PHOTO_COL = 10;
const PHOTO_COL_WIDTH = 32;
const PHOTO_COL_PX = PHOTO_COL_WIDTH * 7;
/** Alto de una fila con foto, en puntos (1 pt = 4/3 px). */
const PHOTO_ROW_PT = 120;
const PHOTO_ROW_PX = (PHOTO_ROW_PT * 4) / 3;
/** Caja en la que se ajusta el recorte sin deformarlo. */
const PHOTO_BOX = { width: 216, height: 150 };
/** Unidades de dibujo de Excel (EMU) por px. */
const EMU_PER_PX = 9525;

/**
 * Incrusta el recorte centrado en la celda «Foto» de la fila, anclado por sus dos esquinas dentro de la celda
 * («mover y cambiar tamaño con las celdas»): así Excel lo mueve al ordenar y lo oculta al filtrar su fila. Con el
 * ancla de una sola esquina las fotos de las filas ocultas se amontonan sobre las visibles.
 */
function placePhoto(wb: ExcelJS.Workbook, ws: ExcelJS.Worksheet, rowNumber: number, crop: NonNullable<XlsxCrops[string]>) {
  const k = Math.min(PHOTO_BOX.width / crop.width, PHOTO_BOX.height / crop.height);
  const width = Math.round(crop.width * k);
  const height = Math.round(crop.height * k);
  const id = wb.addImage({ buffer: crop.data as unknown as ExcelJS.Buffer, extension: "jpeg" });
  const left = (PHOTO_COL_PX - width) / 2;
  const top = (PHOTO_ROW_PX - height) / 2;
  // Ancla «nativa» de exceljs: celda (base 0) y desplazamiento dentro de ella en EMU, sin pasar por sus fracciones.
  const at = (x: number, y: number) => ({
    nativeCol: PHOTO_COL - 1,
    nativeColOff: Math.round(x * EMU_PER_PX),
    nativeRow: rowNumber - 1,
    nativeRowOff: Math.round(y * EMU_PER_PX),
  });
  ws.addImage(id, {
    tl: at(left, top),
    br: at(left + width, top + height),
    editAs: "twoCell",
  } as unknown as ExcelJS.ImageRange);
}

function buildDamages(wb: ExcelJS.Workbook, ws: ExcelJS.Worksheet, model: ReportModel, t: ReportText, crops: XlsxCrops) {
  const x = t.xlsx;
  // «Radio inicio–fin»: columna al final, solo en Single Stop y si algún daño lo trae; sin ella el Excel es el de
  // siempre (Standard no la muestra aunque los daños tengan inicio y fin guardados).
  const withRange =
    model.method === "single_stop" &&
    model.blades.some((s) => s.damages.some((d) => radiusRange(d.radiusStartM, d.radiusEndM) !== null));
  ws.columns = [
    { header: cellText(t.labels.blade), width: 12 },
    { header: cellText(t.labels.number), width: 7 },
    { header: cellText(t.labels.section), width: 24 },
    { header: cellText(t.labels.type), width: 22 },
    { header: cellText(x.category), width: 11 },
    { header: cellText(x.radiusM), width: 11 },
    { header: cellText(x.longitudinalMm), width: 18 },
    { header: cellText(x.transverseMm), width: 17 },
    { header: cellText(t.labels.comment), width: 70 },
    { header: cellText(x.photo), width: PHOTO_COL_WIDTH },
    { header: cellText(x.image), width: 22 },
    ...(withRange ? [{ header: cellText(x.radiusRange), width: 20 }] : []),
  ];
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  // Con alguna foto en la hoja, TODAS las filas llevan el alto de foto: Excel no mueve el alto de fila al ordenar,
  // y una foto que cayera en una fila baja quedaría aplastada.
  const tall = Object.values(crops).some((c) => c !== null);

  for (const section of model.blades) {
    for (const d of section.damages) {
      // undefined: el daño no lleva foto (sin fuente) → celda vacía; null: debía salir y falló.
      const crop = crops[d.findingId];
      const row = ws.addRow([
        cellText(d.blade === null ? t.labels.noBlade : d.blade),
        d.number,
        d.face ? cellText(t.faces[d.face]) : null,
        cellText(d.typeLabel),
        d.severity,
        d.radiusM,
        d.lengthMm,
        d.widthMm,
        commentText(d, t) === "" ? null : cellText(commentText(d, t)),
        // Foto: la imagen va flotando sobre la celda; el texto solo sale si el recorte debía salir y falló.
        crop === null ? cellText(t.labels.imageNotAvailable) : null,
        { text: t.labels.viewFullImage, hyperlink: d.link },
        ...(withRange
          ? [(() => {
              const r = radiusRange(d.radiusStartM, d.radiusEndM);
              return r === null ? null : r.replace(/ m$/, "");
            })()]
          : []),
      ]);
      row.getCell(6).numFmt = "0.00";
      row.getCell(9).alignment = { wrapText: true, vertical: "top" };
      const sev = row.getCell(5);
      sev.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(SEVERITY_COLORS[d.severity]) } };
      sev.font = { bold: true, color: { argb: onSeverityArgb(d.severity) } };
      sev.alignment = { horizontal: "center", vertical: "top" };
      row.getCell(11).font = { color: { argb: "FF0563C1" }, underline: true };
      if (crop === null) row.getCell(PHOTO_COL).font = { italic: true, color: { argb: "FF6B7280" } };
      for (const c of withRange ? [1, 2, 3, 4, 6, 7, 8, 10, 11, 12] : [1, 2, 3, 4, 6, 7, 8, 10, 11]) row.getCell(c).alignment = { vertical: "top", ...row.getCell(c).alignment };
      if (tall) row.height = PHOTO_ROW_PT;
      if (crop) placePhoto(wb, ws, row.number, crop);
    }
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: withRange ? 12 : 11 } };
}

/**
 * Excel del reporte. `crops`: recorte de cada daño para la columna «Foto» (por id de daño). Un id ausente deja la
 * celda vacía; con null, «Imagen no disponible».
 */
export async function renderReportXlsx(model: ReportModel, crops: XlsxCrops = {}): Promise<Buffer> {
  const t = REPORT_TEXT[model.lang];
  const wb = new ExcelJS.Workbook();
  wb.creator = "NEXUS";
  wb.title = t.documentTitle;
  wb.created = new Date();
  buildSummary(wb.addWorksheet(t.xlsx.summarySheet), model, t);
  buildDamages(wb, wb.addWorksheet(t.xlsx.damagesSheet), model, t, crops);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
