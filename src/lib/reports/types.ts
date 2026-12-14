export type ReportLanguage = "es" | "en";
export type ReportFormat = "pdf" | "xlsx";
export type BladeId = "A" | "B" | "C";
export type Face = "LE" | "TE" | "PS" | "SS";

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
  region: { type: "box" | "polygon"; points: [number, number][] } | null;
  notes: string | null;
  updatedAt: string;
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
    updatedAt: string;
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
  /** Por id de daño. */
  translations: Record<string, { text: string; sourceHash: string }>;
};
