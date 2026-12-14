import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import { clampPage } from "@/lib/reports/downloads-filters";
import { numberDamages } from "@/lib/reports/model";
import { translationState, type TranslationFilters, type TranslationState } from "@/lib/reports/translation-state";
import type { BladeId, Face } from "@/lib/reports/types";
import { oneOrNull } from "@/services/inspections/viewer-data";
import { FINDING_SELECT, toRawFindings } from "./load";

export const TRANSLATIONS_PAGE_SIZE = 50;
/** Daños que se leen como mucho; con más, la página pide filtrar por proyecto. */
export const TRANSLATION_FINDINGS_CAP = 2000;
/** Filas por consulta: el `max_rows` de PostgREST. */
const DB_PAGE = 1000;
/** Inspecciones por consulta de daños: sus ids van en la URL (`in.(…)`), que tiene límite de largo. */
const INSPECTION_GROUP = 100;

const INSPECTION_SELECT = "id, project_id, projects(name), assets(name, sites(name))" as const;
/** Los del reporte, más la pala y cara del mosaico (daño en reconstrucción) y la traducción al inglés guardada. */
const QUEUE_FINDING_SELECT =
  `inspection_id, ${FINDING_SELECT}, mosaic:mosaics!findings_mosaic_id_fkey(id, blade, face), finding_translations(source_hash, text, origin)` as const;

export type TranslationRow = {
  findingId: string;
  projectId: string;
  projectName: string;
  inspectionId: string;
  parkName: string;
  turbineName: string;
  blade: BladeId | null;
  face: Face | null;
  /** El número del daño en el reporte (por pala). */
  number: number;
  /** Tipo de daño en español. */
  typeLabel: string;
  severity: 1 | 2 | 3 | 4 | 5;
  /** Comentario en español, sin espacios al inicio ni al final. */
  notes: string;
  state: TranslationState;
};

type InspectionMeta = { rank: number; projectId: string; projectName: string; parkName: string; turbineName: string };

const collator = new Intl.Collator("es", { numeric: true, sensitivity: "base" });
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const bladeRank = (b: BladeId | null) => (b ? "ABC".indexOf(b) : 3);

/**
 * Cola de traducciones al inglés de los comentarios de daños confirmados en inspecciones de palas aprobadas,
 * leída con el cliente que se le dé: con el de sesión, la RLS deja a cada técnico solo sus proyectos.
 *
 * - Inspecciones `wind_blade`, aprobadas y sin borrar (filtro de proyecto e inspección aquí), las aprobadas más
 *   recientemente primero (hasta 1000; con más, `capped`); de ellas, hasta TRANSLATION_FINDINGS_CAP daños
 *   `confirmed`. Con ese tope, `capped` y fuera la última inspección leída (pudo quedar a medias y numerarse mal),
 *   salvo que sea la única.
 * - Número de cada daño como en el reporte (`numberDamages` con todos los daños de la inspección, tengan o no
 *   comentario); se listan solo los que tienen comentario.
 * - «pending»: sin traducción vigente (desactualizada o sin traducir).
 * - Orden: proyecto, parque, aerogenerador, inspección, pala y número; páginas de TRANSLATIONS_PAGE_SIZE (una
 *   página fuera de rango da la última).
 */
export async function loadTranslationQueue(
  sb: SupabaseClient<Database>,
  filters: TranslationFilters,
): Promise<{ rows: TranslationRow[]; total: number; capped: boolean }> {
  let inspQuery = sb.from("inspections").select(INSPECTION_SELECT).eq("kind", "wind_blade").eq("status", "approved").is("deleting_at", null);
  if (filters.projectId) inspQuery = inspQuery.eq("project_id", filters.projectId);
  if (filters.inspectionId) inspQuery = inspQuery.eq("id", filters.inspectionId);
  const { data: insps, error: inspError } = await inspQuery
    .order("approved_at", { ascending: false, nullsFirst: false })
    .order("id")
    .limit(DB_PAGE);
  if (inspError) throw inspError;
  if (!insps?.length) return { rows: [], total: 0, capped: false };
  let capped = insps.length >= DB_PAGE;

  const meta = new Map<string, InspectionMeta>(
    insps.map((i, rank) => {
      const asset = oneOrNull(i.assets);
      return [
        i.id,
        {
          rank,
          projectId: i.project_id,
          projectName: oneOrNull(i.projects)?.name ?? "",
          parkName: oneOrNull(asset?.sites)?.name ?? "",
          turbineName: asset?.name ?? "",
        },
      ];
    }),
  );

  const ids = insps.map((i) => i.id);
  const findingsPage = (group: string[], from: number, size: number) =>
    sb
      .from("findings")
      .select(QUEUE_FINDING_SELECT)
      .in("inspection_id", group)
      .eq("status", "confirmed")
      .eq("finding_translations.language", "en")
      .order("inspection_id")
      .order("id")
      .range(from, from + size - 1);
  type QueueFinding = NonNullable<Awaited<ReturnType<typeof findingsPage>>["data"]>[number];

  let found: QueueFinding[] = [];
  reading: for (let g = 0; g < ids.length; g += INSPECTION_GROUP) {
    const group = ids.slice(g, g + INSPECTION_GROUP);
    for (let from = 0; ; ) {
      const size = Math.min(DB_PAGE, TRANSLATION_FINDINGS_CAP - found.length);
      const { data, error } = await findingsPage(group, from, size);
      if (error) throw error;
      const page = data ?? [];
      found.push(...page);
      if (found.length >= TRANSLATION_FINDINGS_CAP) break reading;
      if (page.length < size) break;
      from += page.length;
    }
  }
  if (found.length >= TRANSLATION_FINDINGS_CAP) {
    capped = true;
    const last = found[found.length - 1]!.inspection_id;
    if (found.some((f) => f.inspection_id !== last)) found = found.filter((f) => f.inspection_id !== last);
  }

  const byInspection = new Map<string, QueueFinding[]>();
  for (const f of found) {
    const list = byInspection.get(f.inspection_id) ?? [];
    list.push(f);
    byInspection.set(f.inspection_id, list);
  }

  const rows: TranslationRow[] = [];
  for (const [inspectionId, list] of byInspection) {
    const m = meta.get(inspectionId);
    if (!m) continue;
    const mosaics = list.flatMap((f) => oneOrNull(f.mosaic) ?? []);
    const raws = toRawFindings(list, mosaics);
    const numbers = numberDamages(raws);
    const saved = new Map(list.map((f) => [f.id, oneOrNull(f.finding_translations) ?? undefined]));
    for (const f of raws) {
      const notes = f.notes?.trim() ?? "";
      if (!notes) continue;
      const state = translationState(notes, saved.get(f.id));
      if (filters.status === "pending" && state.kind === "fresh") continue;
      rows.push({
        findingId: f.id,
        projectId: m.projectId,
        projectName: m.projectName,
        inspectionId,
        parkName: m.parkName,
        turbineName: m.turbineName,
        blade: f.blade,
        face: f.face,
        number: numbers.get(f.id)!,
        typeLabel: f.typeLabelEs,
        severity: f.severity,
        notes,
        state,
      });
    }
  }

  const rank = (r: TranslationRow) => meta.get(r.inspectionId)!.rank;
  rows.sort(
    (a, b) =>
      collator.compare(a.projectName, b.projectName) ||
      byText(a.projectId, b.projectId) ||
      collator.compare(a.parkName, b.parkName) ||
      collator.compare(a.turbineName, b.turbineName) ||
      rank(a) - rank(b) ||
      bladeRank(a.blade) - bladeRank(b.blade) ||
      a.number - b.number ||
      byText(a.findingId, b.findingId),
  );

  const total = rows.length;
  const page = clampPage(filters.page, total, TRANSLATIONS_PAGE_SIZE);
  const start = (page - 1) * TRANSLATIONS_PAGE_SIZE;
  return { rows: rows.slice(start, start + TRANSLATIONS_PAGE_SIZE), total, capped };
}
