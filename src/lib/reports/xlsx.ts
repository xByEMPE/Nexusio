import ExcelJS from "exceljs";
import { fill, REPORT_TEXT, SEVERITY_COLORS, SEVERITY_DARK_TEXT, type ReportText } from "./i18n";
import { bladeLabel, droneName, orDash, radiusRange, turbineModel, unassignedCount, userText } from "./pdf/format";
import type { DamageEntry, ReportModel } from "./types";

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

function buildDamages(ws: ExcelJS.Worksheet, model: ReportModel, t: ReportText) {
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
    { header: cellText(x.image), width: 22 },
    ...(withRange ? [{ header: cellText(x.radiusRange), width: 20 }] : []),
  ];
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];

  for (const section of model.blades) {
    for (const d of section.damages) {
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
      row.getCell(10).font = { color: { argb: "FF0563C1" }, underline: true };
      for (const c of withRange ? [1, 2, 3, 4, 6, 7, 8, 10, 11] : [1, 2, 3, 4, 6, 7, 8, 10]) row.getCell(c).alignment = { vertical: "top", ...row.getCell(c).alignment };
    }
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: withRange ? 11 : 10 } };
}

export async function renderReportXlsx(model: ReportModel): Promise<Buffer> {
  const t = REPORT_TEXT[model.lang];
  const wb = new ExcelJS.Workbook();
  wb.creator = "NEXUS";
  wb.title = t.documentTitle;
  wb.created = new Date();
  buildSummary(wb.addWorksheet(t.xlsx.summarySheet), model, t);
  buildDamages(wb.addWorksheet(t.xlsx.damagesSheet), model, t);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
