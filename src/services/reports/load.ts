import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import type { BladeId, DroneSpec, Face, InspectionMethod, RawFinding, RawMosaic, ReportRaw } from "@/lib/reports/types";
import { normalizeDroneName } from "@/lib/reports/drone-name";
import { oneOrNull } from "@/services/inspections/viewer-data";

type Region = NonNullable<RawFinding["region"]>;

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const BLADES: BladeId[] = ["A", "B", "C"];

/** Región tal como se guardó (normalizada 0..1 sobre la foto o el mosaico); null si no tiene la forma esperada. */
function toRegion(value: unknown): Region | null {
  if (!value || typeof value !== "object") return null;
  const { type, points } = value as { type?: unknown; points?: unknown };
  if (type !== "box" && type !== "polygon") return null;
  if (!Array.isArray(points) || points.length === 0) return null;
  const ok = points.every(
    (p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && Number.isFinite(n)),
  );
  return ok ? { type, points: points as [number, number][] } : null;
}

const severity = (n: number) => Math.min(5, Math.max(1, Math.round(n))) as RawFinding["severity"];

/** Columnas de un daño para el reporte (las que lee `toRawFindings`). */
export const FINDING_SELECT =
  "id, capture_id, mosaic_id, severity, width_mm, length_mm, radius_m, radius_start_m, radius_end_m, region, notes, finding_types(label_es, label_en), captures(preview_path, original_path, width_px, height_px, blade_captures(blade, face))" as const;

type OneOrMany<T> = T | T[] | null;

/** Fila de `findings` leída con FINDING_SELECT (los embebidos llegan como objeto o lista). */
export type FindingRow = {
  id: string;
  capture_id: string | null;
  mosaic_id: string | null;
  severity: number;
  width_mm: number | null;
  length_mm: number | null;
  radius_m: number | null;
  radius_start_m: number | null;
  radius_end_m: number | null;
  region: unknown;
  notes: string | null;
  finding_types: OneOrMany<{ label_es: string; label_en: string }>;
  captures: OneOrMany<{
    preview_path: string | null;
    original_path: string;
    width_px: number;
    height_px: number;
    blade_captures: OneOrMany<{ blade: string | null; face: string | null }>;
  }>;
};

/**
 * Daños del reporte a partir de filas leídas con FINDING_SELECT, ordenados por id. Pala y cara salen de
 * `blade_captures` (daño en foto) o del mosaico (daño en reconstrucción; `mosaics` debe incluir los de sus daños).
 */
export function toRawFindings(rows: FindingRow[], mosaics: { id: string; blade: string | null; face: string | null }[]): RawFinding[] {
  const mosaicPlace = new Map(mosaics.map((m) => [m.id, { blade: m.blade, face: m.face }]));
  return rows
    .map((f): RawFinding => {
      const type = oneOrNull(f.finding_types);
      const cap = f.capture_id ? oneOrNull(f.captures) : null;
      const bc = cap ? oneOrNull(cap.blade_captures) : null;
      const place = cap ? bc : f.mosaic_id ? mosaicPlace.get(f.mosaic_id) : null;
      return {
        id: f.id,
        captureId: f.capture_id,
        mosaicId: f.mosaic_id,
        typeLabelEs: type?.label_es ?? "",
        typeLabelEn: type?.label_en ?? "",
        severity: severity(f.severity),
        widthMm: f.width_mm,
        lengthMm: f.length_mm,
        radiusM: f.radius_m,
        radiusStartM: f.radius_start_m,
        radiusEndM: f.radius_end_m,
        region: toRegion(f.region),
        notes: f.notes,
        blade: (place?.blade ?? null) as BladeId | null,
        face: (place?.face ?? null) as Face | null,
        capture: cap
          ? { previewPath: cap.preview_path, originalPath: cap.original_path, widthPx: cap.width_px, heightPx: cap.height_px }
          : null,
      };
    })
    .sort(byId);
}

/**
 * Datos crudos del reporte de una inspección, leídos con el cliente de SERVICIO (sin RLS: quien llama ya
 * verificó el permiso). null si la inspección no existe, no es de palas (`wind_blade`), no está aprobada o se
 * está borrando. Solo entran
 * los daños `confirmed`; pala y cara salen de `blade_captures` (daño en foto) o del mosaico (daño en
 * reconstrucción). Mosaicos del reporte: `blade_strip` RGB. Listas ordenadas por id (huella estable).
 * Sin `updated_at` de daños ni inspección: cambia sin tocar el contenido (p. ej. «Marcar como revisado») y
 * movería la huella; el del mosaico sí entra (el modelo elige la tira más reciente con él). `capturedBlades`:
 * palas con alguna foto en `blade_captures`, para reportar también una pala limpia sin tira.
 * `translations` va vacío: lo llena el orquestador.
 */
export async function loadReportRaw(db: SupabaseClient<Database>, inspectionId: string): Promise<ReportRaw | null> {
  const { data: insp, error } = await db
    .from("inspections")
    .select(
      "id, project_id, asset_id, kind, status, deleting_at, inspected_at, created_at, pilot_name, drone_model, blade_length_m, asset_lat, asset_lon, method",
    )
    .eq("id", inspectionId)
    .maybeSingle();
  if (error) throw error;
  // El reporte es de palas: solo inspecciones de aerogenerador.
  if (!insp || insp.kind !== "wind_blade" || insp.status !== "approved" || insp.deleting_at) return null;

  const droneName = insp.drone_model?.trim() ?? "";
  // Palas fotografiadas en UNA consulta que parte de las capturas de la inspección (índice por inspection_id; nada
  // desde blade_captures, sin índice por pala): un alias por pala con como mucho una foto. Traer todas las capturas
  // y quitar repetidas no sirve: una inspección puede tener miles de fotos y PostgREST corta en max_rows (1000).
  const bladeQuery = db
    .from("inspections")
    .select(
      "a:captures!captures_inspection_id_fkey(blade_captures!inner(blade)), " +
        "b:captures!captures_inspection_id_fkey(blade_captures!inner(blade)), " +
        "c:captures!captures_inspection_id_fkey(blade_captures!inner(blade))",
    )
    .eq("id", inspectionId)
    .eq("a.blade_captures.blade", "A")
    .eq("b.blade_captures.blade", "B")
    .eq("c.blade_captures.blade", "C")
    .limit(1, { referencedTable: "a" })
    .limit(1, { referencedTable: "b" })
    .limit(1, { referencedTable: "c" })
    .maybeSingle();
  const [assetRes, specRes, findingsRes, mosaicsRes, droneRes, bladeRes] = await Promise.all([
    db.from("assets").select("name, code, lat, lon, site_id").eq("id", insp.asset_id).maybeSingle(),
    db.from("wind_turbine_specs").select("manufacturer, model, blade_length_m").eq("asset_id", insp.asset_id).maybeSingle(),
    db.from("findings").select(FINDING_SELECT).eq("inspection_id", inspectionId).eq("status", "confirmed"),
    db
      .from("mosaics")
      .select(
        "id, kind, spectrum, blade, face, format, path, width_px, height_px, root_row_px, tip_row_px, root_at_top, mm_per_px, updated_at",
      )
      .eq("inspection_id", inspectionId),
    droneName
      ? db
          .from("drone_models")
          .select("name, manufacturer, sensor, resolution_mp, aperture, shutter, focal, notes_es, notes_en")
          .eq("name_key", normalizeDroneName(droneName))
          .order("name")
          .limit(1)
      : Promise.resolve({ data: [], error: null }),
    bladeQuery,
  ]);
  for (const r of [assetRes, specRes, findingsRes, mosaicsRes, droneRes, bladeRes]) if (r.error) throw r.error;
  // Con foto si su alias trae alguna captura (el filtro `!inner` ya dejó solo las de esa pala).
  const photos = (bladeRes.data ?? {}) as Partial<Record<"a" | "b" | "c", unknown[] | null>>;
  const capturedBlades = BLADES.filter((b) => (photos[b.toLowerCase() as "a" | "b" | "c"]?.length ?? 0) > 0);

  const asset = assetRes.data;
  if (!asset) return null;
  const { data: site, error: siteErr } = await db.from("sites").select("name").eq("id", asset.site_id).maybeSingle();
  if (siteErr) throw siteErr;

  const spec = specRes.data;
  const mosaicRows = mosaicsRes.data ?? [];
  const findings = toRawFindings(findingsRes.data ?? [], mosaicRows);

  const mosaics: RawMosaic[] = mosaicRows
    .filter((m) => m.kind === "blade_strip" && m.spectrum === "rgb")
    .map((m) => ({
      id: m.id,
      blade: m.blade,
      face: m.face,
      format: m.format,
      path: m.path,
      widthPx: m.width_px,
      heightPx: m.height_px,
      rootRowPx: m.root_row_px,
      tipRowPx: m.tip_row_px,
      rootAtTop: m.root_at_top,
      mmPerPx: m.mm_per_px,
      updatedAt: m.updated_at,
    }))
    .sort(byId);

  const d = droneRes.data?.[0];
  const drone: DroneSpec | null = d
    ? {
        name: d.name,
        manufacturer: d.manufacturer,
        sensor: d.sensor,
        resolutionMp: d.resolution_mp,
        aperture: d.aperture,
        shutter: d.shutter,
        focal: d.focal,
        notesEs: d.notes_es,
        notesEn: d.notes_en,
      }
    : droneName
      ? // Fuera del catálogo: la sección Equipo muestra solo el nombre.
        { name: droneName, manufacturer: null, sensor: null, resolutionMp: null, aperture: null, shutter: null, focal: null, notesEs: null, notesEn: null }
      : null;

  // Coordenadas del activo; si no tiene, la posición registrada en la inspección (como el mapa de parques).
  const assetHasPos = asset.lat != null && asset.lon != null;
  return {
    inspection: {
      id: insp.id,
      projectId: insp.project_id,
      inspectedAt: insp.inspected_at ?? insp.created_at,
      pilotName: insp.pilot_name,
      droneModel: insp.drone_model,
      bladeLengthM: insp.blade_length_m,
      method: insp.method === "single_stop" || insp.method === "standard" ? (insp.method as InspectionMethod) : null,
    },
    park: { name: site?.name ?? "" },
    turbine: {
      name: asset.name,
      code: asset.code,
      lat: assetHasPos ? asset.lat : (insp.asset_lat ?? null),
      lon: assetHasPos ? asset.lon : (insp.asset_lon ?? null),
      manufacturer: spec?.manufacturer ?? null,
      model: spec?.model ?? null,
      bladeLengthM: spec?.blade_length_m ?? null,
    },
    drone,
    findings,
    mosaics,
    capturedBlades,
    translations: {},
  };
}
