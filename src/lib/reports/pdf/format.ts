import { fill, type ReportText } from "../i18n";
import type { BladeId, BladeSection, DamageEntry, DroneSpec, ReportModel } from "../types";

export const DASH = "—";

export function radius(m: number | null): string {
  return m === null ? DASH : `${m.toFixed(1)} m`;
}

/** «12.3–15.8 m» (como `radius`, un decimal); null si falta inicio o fin. */
export function radiusRange(start: number | null, end: number | null): string | null {
  return start === null || end === null ? null : `${start.toFixed(1)}–${end.toFixed(1)} m`;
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

/** Texto capturado por usuarios: saltos `\r\n`/`\r` → `\n`, tabuladores → espacio, sin otros controles. */
export function userText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "");
}

const LONG_WORD = 24;
const WORD_CHUNK = 12;

/**
 * «Sílabas» para el corte de línea de react-pdf: las palabras normales quedan enteras (sin guiones de
 * corte en español) y los tokens sin espacios de más de 24 caracteres (URLs, códigos) se parten cada 12
 * para que nunca rebasen su caja. Se usa como callback de separación en lugar de U+200B: Geist no tiene
 * ese glifo y react-pdf lo dibuja como « -».
 */
export function longWordParts(word: string): string[] {
  const chars = Array.from(word);
  if (chars.length <= LONG_WORD) return [word];
  const parts: string[] = [];
  for (let i = 0; i < chars.length; i += WORD_CHUNK) parts.push(chars.slice(i, i + WORD_CHUNK).join(""));
  return parts;
}

function cutAtWord(line: string, max: number): string {
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.7 ? cut.slice(0, space) : cut).trimEnd();
}

/** Líneas estimadas de un texto en una caja de `charsPerLine` caracteres por línea. */
export function estimateLines(text: string, charsPerLine: number): number {
  return text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
}

/**
 * Recorta a un alto estimado de `maxLines` líneas (cada línea de texto cuenta `ceil(largo / charsPerLine)`)
 * y termina en «…» si cortó. Para la ficha, que debe caber en una página; la tabla muestra el texto completo.
 */
export function clampText(text: string, { maxLines, charsPerLine }: { maxLines: number; charsPerLine: number }): string {
  const out: string[] = [];
  let used = 0;
  for (const line of text.split("\n")) {
    const cost = Math.max(1, Math.ceil(line.length / charsPerLine));
    if (used + cost <= maxLines) {
      out.push(line);
      used += cost;
      continue;
    }
    const room = maxLines - used;
    if (room > 0) out.push(cutAtWord(line, room * charsPerLine - 1));
    return `${out.join("\n").trimEnd()}…`;
  }
  return out.join("\n");
}

/** Comentario de la ficha: recortado a ~8 líneas, con «(sin traducir)» después del recorte. */
export function sheetComment(entry: DamageEntry, t: ReportText): string {
  if (entry.comment.trim() === "") return DASH;
  const text = clampText(entry.comment, { maxLines: 8, charsPerLine: 75 });
  return entry.commentUntranslated ? `${text} ${t.labels.untranslated}` : text;
}

const clean = (v: string | null): string | null => (v === null ? null : userText(v));

/** Normaliza todo el texto capturado por usuarios que llega al PDF. */
export function sanitizeModel(model: ReportModel): ReportModel {
  const { park, turbine, drone } = model;
  return {
    ...model,
    park: { ...park, name: userText(park.name) },
    turbine: {
      ...turbine,
      name: userText(turbine.name),
      code: clean(turbine.code),
      manufacturer: clean(turbine.manufacturer),
      model: clean(turbine.model),
    },
    drone: drone && {
      ...drone,
      name: userText(drone.name),
      manufacturer: clean(drone.manufacturer),
      sensor: clean(drone.sensor),
      aperture: clean(drone.aperture),
      shutter: clean(drone.shutter),
      focal: clean(drone.focal),
      notesEs: clean(drone.notesEs),
      notesEn: clean(drone.notesEn),
    },
    blades: model.blades.map((b) => ({
      ...b,
      damages: b.damages.map((d) => ({ ...d, typeLabel: userText(d.typeLabel), comment: userText(d.comment) })),
    })),
  };
}
