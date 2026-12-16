import { noteHash } from "./hash";
import type {
  BladeId,
  BladeSection,
  DamageEntry,
  Face,
  RawFinding,
  RawMosaic,
  ReportLanguage,
  ReportModel,
  ReportRaw,
} from "./types";

const BLADES: BladeId[] = ["A", "B", "C"];
const TIME_ZONE = "America/Mexico_City";

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

/** dd/mm/aaaa en hora de Ciudad de México. */
function formatDate(value: Date | string): string {
  const parts = dateFormat.formatToParts(typeof value === "string" ? new Date(value) : value);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")}`;
}

/** Longitud válida (> 0) o null. */
function positive(v: number | null): number | null {
  return v !== null && v > 0 ? v : null;
}

function compareDamages(a: RawFinding, b: RawFinding): number {
  if (a.severity !== b.severity) return b.severity - a.severity;
  if (a.radiusM !== b.radiusM) {
    if (a.radiusM === null) return 1;
    if (b.radiusM === null) return -1;
    return b.radiusM - a.radiusM;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Daños por pala (null = sin pala), en el orden de llegada. */
function groupByBlade(findings: RawFinding[]): Map<BladeId | null, RawFinding[]> {
  const grouped = new Map<BladeId | null, RawFinding[]>();
  for (const f of findings) {
    const list = grouped.get(f.blade) ?? [];
    list.push(f);
    grouped.set(f.blade, list);
  }
  return grouped;
}

/**
 * Número de cada daño en el reporte (por id): 1..n dentro de su pala (los sin pala, aparte), por severidad desc,
 * radio desc (nulos al final) e id. Cuentan todos los daños dados, tengan o no comentario.
 */
export function numberDamages(findings: RawFinding[]): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const list of groupByBlade(findings).values()) {
    [...list].sort(compareDamages).forEach((f, i) => numbers.set(f.id, i + 1));
  }
  return numbers;
}

function resolveComment(
  f: RawFinding,
  lang: ReportLanguage,
  translations: ReportRaw["translations"],
): { comment: string; untranslated: boolean } {
  const notes = f.notes ?? "";
  if (lang === "es" || notes.trim() === "") return { comment: notes, untranslated: false };
  const t = translations[f.id];
  if (t && t.sourceHash === noteHash(notes)) return { comment: t.text, untranslated: false };
  return { comment: notes, untranslated: true };
}

/** Un mosaico por (pala, cara): el de `updatedAt` más reciente. */
function latestMosaics(mosaics: RawMosaic[]): Map<BladeId, Map<Face, RawMosaic>> {
  const out = new Map<BladeId, Map<Face, RawMosaic>>();
  for (const m of mosaics) {
    if (!m.blade || !m.face) continue;
    const faces = out.get(m.blade) ?? new Map<Face, RawMosaic>();
    const cur = faces.get(m.face);
    if (!cur || Date.parse(m.updatedAt) > Date.parse(cur.updatedAt)) faces.set(m.face, m);
    out.set(m.blade, faces);
  }
  return out;
}

function pickStrips(faces: Map<Face, RawMosaic> | undefined): BladeSection["strips"] {
  if (!faces) return [];
  const used = new Set<Face>();
  const take = (order: Face[]): { face: Face; mosaic: RawMosaic } | null => {
    for (const face of order) {
      const mosaic = faces.get(face);
      if (mosaic && !used.has(face)) {
        used.add(face);
        return { face, mosaic };
      }
    }
    return null;
  };
  const ps = take(["PS", "LE", "TE"]);
  const ss = take(["SS", "LE", "TE"]);
  return [ps, ss].filter((s): s is { face: Face; mosaic: RawMosaic } => s !== null);
}

export function buildReportModel(
  raw: ReportRaw,
  opts: { lang: ReportLanguage; siteUrl: string; generatedAt: Date; reportCode: string },
): ReportModel {
  const { lang, siteUrl, generatedAt, reportCode } = opts;

  const bySeverity: Record<1 | 2 | 3 | 4 | 5, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const byBlade: Record<BladeId, number> = { A: 0, B: 0, C: 0 };
  for (const f of raw.findings) {
    bySeverity[f.severity] += 1;
    if (f.blade) byBlade[f.blade] += 1;
  }
  const grouped = groupByBlade(raw.findings);
  const numbers = numberDamages(raw.findings);

  const toEntries = (list: RawFinding[]): DamageEntry[] =>
    [...list].sort(compareDamages).map((f) => {
      const { comment, untranslated } = resolveComment(f, lang, raw.translations);
      return {
        number: numbers.get(f.id)!,
        findingId: f.id,
        blade: f.blade,
        face: f.face,
        typeLabel: lang === "es" ? f.typeLabelEs : f.typeLabelEn,
        severity: f.severity,
        radiusM: f.radiusM,
        radiusStartM: f.radiusStartM ?? null,
        radiusEndM: f.radiusEndM ?? null,
        lengthMm: f.lengthMm,
        widthMm: f.widthMm,
        comment,
        commentUntranslated: untranslated,
        link: `${siteUrl}/r/dano/${f.id}`,
        finding: f,
      };
    });

  const mosaics = latestMosaics(raw.mosaics);
  const photographed = new Set(raw.capturedBlades);
  const blades: BladeSection[] = [];
  const bladesInspected: BladeId[] = [];
  for (const blade of BLADES) {
    const damages = toEntries(grouped.get(blade) ?? []);
    const strips = pickStrips(mosaics.get(blade));
    // Inspeccionada: con daños, con tira o con fotos (una pala limpia sin reconstrucción también se reporta).
    if (damages.length === 0 && strips.length === 0 && !photographed.has(blade)) continue;
    bladesInspected.push(blade);
    blades.push({ blade, damages, strips });
  }
  const unassigned = grouped.get(null) ?? [];
  if (unassigned.length > 0) blades.push({ blade: null, damages: toEntries(unassigned), strips: [] });

  const { lat, lon } = raw.turbine;
  return {
    lang,
    reportCode,
    generatedAt: formatDate(generatedAt),
    inspectionDate: formatDate(raw.inspection.inspectedAt),
    park: raw.park,
    turbine: raw.turbine,
    coords: lat === null || lon === null ? null : `${lat.toFixed(6)}, ${lon.toFixed(6)}`,
    bladesInspected,
    bladeLengthM: positive(raw.turbine.bladeLengthM) ?? positive(raw.inspection.bladeLengthM),
    drone: raw.drone,
    method: raw.inspection.method ?? null,
    totals: { all: raw.findings.length, bySeverity, byBlade },
    blades,
  };
}
