import { fill, type ReportText } from "../i18n";
import type { BladeId, BladeSection, DamageEntry, DroneSpec, ReportModel } from "../types";

export const DASH = "—";

export function radius(m: number | null): string {
  return m === null ? DASH : `${m.toFixed(1)} m`;
}

export function mm(v: number | null): string {
  return v === null ? DASH : `${Math.round(v)} mm`;
}

/** «120 × 40 mm»; un lado nulo sale «—»; ambos nulos, «—». */
export function dimensions(lengthMm: number | null, widthMm: number | null): string {
  if (lengthMm === null && widthMm === null) return DASH;
  const n = (v: number | null) => (v === null ? DASH : String(Math.round(v)));
  return `${n(lengthMm)} × ${n(widthMm)} mm`;
}

export function orDash(v: string | null | undefined): string {
  return v === null || v === undefined || v.trim() === "" ? DASH : v;
}

/** Comentario con «(sin traducir)» cuando aplica; «—» si está vacío. */
export function comment(entry: DamageEntry, t: ReportText): string {
  if (entry.comment.trim() === "") return DASH;
  return entry.commentUntranslated ? `${entry.comment} ${t.labels.untranslated}` : entry.comment;
}

export function bladeLabel(blade: BladeId | null, t: ReportText): string {
  return blade === null ? t.labels.noBlade : fill(t.labels.bladeValue, { blade });
}

/** «Pala A · Borde de ataque (LE)». */
export function sectionLabel(entry: DamageEntry, t: ReportText): string {
  const face = entry.face ? t.faces[entry.face] : DASH;
  return `${bladeLabel(entry.blade, t)} · ${face}`;
}

export function sectionTitle(section: BladeSection, index: number, t: ReportText): string {
  return section.blade === null
    ? fill(t.blade.unassignedTitle, { n: index + 1 })
    : fill(t.blade.title, { n: index + 1, blade: section.blade });
}

/** «Todas las palas (A, B, C)», «A, B» o «—». */
export function bladesList(model: ReportModel, t: ReportText): string {
  const list = model.bladesInspected.join(", ");
  if (model.bladesInspected.length === 0) return DASH;
  return model.bladesInspected.length === 3 ? fill(t.cover.allBlades, { list }) : list;
}

export function turbineModel(model: ReportModel): string {
  return orDash([model.turbine.manufacturer, model.turbine.model].filter(Boolean).join(" "));
}

export function unassignedCount(model: ReportModel): number {
  const { all, byBlade } = model.totals;
  return all - byBlade.A - byBlade.B - byBlade.C;
}

/** «Pala A: 2, Pala B: 2, Pala C: 1[, Sin pala: 1]». */
export function bladeBreakdown(model: ReportModel, t: ReportText): string {
  const parts = (["A", "B", "C"] as const).map((b) => `${bladeLabel(b, t)}: ${model.totals.byBlade[b]}`);
  const none = unassignedCount(model);
  if (none > 0) parts.push(`${t.labels.noBlade}: ${none}`);
  return parts.join(", ");
}

export function droneName(drone: DroneSpec): string {
  const { manufacturer, name } = drone;
  if (!manufacturer || name.toLowerCase().startsWith(manufacturer.toLowerCase())) return name;
  return `${manufacturer} ${name}`;
}
