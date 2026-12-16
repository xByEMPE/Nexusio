export type ReportLanguage = "es" | "en";
export type ReportFormat = "pdf" | "xlsx";
export type BladeId = "A" | "B" | "C";
export type Face = "LE" | "TE" | "PS" | "SS";
/** Método de vuelo de la inspección (`inspections.method`); null en las anteriores a Single Stop. */
export type InspectionMethod = "standard" | "single_stop";

export type DroneSpec = {
  name: string;
  manufacturer: string | null;
  sensor: string | null;
  resolutionMp: number | null;
  aperture: string | null;
  shutter: string | null;
  focal: string | null;
  notesEs: string | null;
  notesEn: string | null;
};

export type RawFinding = {
  id: string;
  captureId: string | null;
  mosaicId: string | null;
  typeLabelEs: string;
  typeLabelEn: string;
  severity: 1 | 2 | 3 | 4 | 5;
  widthMm: number | null;
  lengthMm: number | null;
  radiusM: number | null;
  /** Radio al inicio y al fin del daño (Single Stop); null si no se midieron. */
  radiusStartM?: number | null;
  radiusEndM?: number | null;
  /** Coordenadas normalizadas 0..1 sobre el ancho y el alto de la foto (no px). */
  region: { type: "box" | "polygon"; points: [number, number][] } | null;
  notes: string | null;
  blade: BladeId | null;
  face: Face | null;
  capture: { previewPath: string | null; originalPath: string; widthPx: number; heightPx: number } | null;
};

export type RawMosaic = {
  id: string;
  blade: BladeId | null;
  face: Face | null;
  format: "image" | "dzi";
  path: string;
  widthPx: number | null;
  heightPx: number | null;
  rootRowPx: number | null;
  tipRowPx: number | null;
  rootAtTop: boolean | null;
  mmPerPx: number | null;
  updatedAt: string;
};

export type ReportRaw = {
  inspection: {
    id: string;
    projectId: string;
    inspectedAt: string;
    pilotName: string | null;
    droneModel: string | null;
    bladeLengthM: number | null;
    /** Solo con `single_stop` el reporte muestra «Radio inicio–fin». Ausente = null. */
    method?: InspectionMethod | null;
  };
  park: { name: string };
  turbine: {
    name: string;
    code: string | null;
    lat: number | null;
    lon: number | null;
    manufacturer: string | null;
    model: string | null;
    bladeLengthM: number | null;
  };
  drone: DroneSpec | null;
  findings: RawFinding[];
  mosaics: RawMosaic[];
  /**
   * Palas con al menos una foto en la inspección (sin repetir, en orden A..C): una pala fotografiada sin daños ni
   * tira también cuenta como inspeccionada y tiene su sección («No se localizaron daños en esta pala»).
   */
  capturedBlades: BladeId[];
  /** Por id de daño. */
  translations: Record<string, { text: string; sourceHash: string }>;
};

export type DamageEntry = {
  /** 1..n por pala. */
  number: number;
  findingId: string;
  blade: BladeId | null;
  face: Face | null;
  typeLabel: string;
  severity: 1 | 2 | 3 | 4 | 5;
  radiusM: number | null;
  radiusStartM: number | null;
  radiusEndM: number | null;
  lengthMm: number | null;
  widthMm: number | null;
  /** "" si vacío. */
  comment: string;
  commentUntranslated: boolean;
  link: string;
  finding: RawFinding;
};

/**
 * Recortes de los daños para la columna «Foto» del Excel, por id de daño: el JPEG con su tamaño en px. null = el
 * recorte debía salir y falló («Imagen no disponible»); id ausente = el daño no lleva foto (celda vacía).
 */
export type XlsxCrops = Record<string, { data: Buffer; width: number; height: number } | null>;

export type BladeSection = {
  blade: BladeId | null;
  damages: DamageEntry[];
  /** Máx 2. */
  strips: { face: Face; mosaic: RawMosaic }[];
};

export type ReportModel = {
  lang: ReportLanguage;
  reportCode: string;
  /** dd/mm/aaaa */
  generatedAt: string;
  /** dd/mm/aaaa */
  inspectionDate: string;
  park: ReportRaw["park"];
  turbine: ReportRaw["turbine"];
  /** "16.535302, -94.993482" */
  coords: string | null;
  bladesInspected: BladeId[];
  /** Longitud > 0 del aerogenerador, si no la de la inspección, si no null (guía de la ficha). */
  bladeLengthM: number | null;
  drone: DroneSpec | null;
  /** Método de la inspección: la línea y la columna «Radio inicio–fin» solo salen con `single_stop`. */
  method: InspectionMethod | null;
  totals: {
    all: number;
    bySeverity: Record<1 | 2 | 3 | 4 | 5, number>;
    byBlade: Record<BladeId, number>;
  };
  blades: BladeSection[];
};
