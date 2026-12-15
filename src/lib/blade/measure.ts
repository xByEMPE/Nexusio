import { bladePlane, hasAxis, radiusAtPoint, type BladeGeometry } from "./frame";
import { radiusAtRow } from "./radius";
import type { Pt } from "./transform";

/**
 * Región normalizada (0–1 sobre el ancho y el alto de la foto). `aligned`: recuadro alineado con la
 * pala, guardado como polígono de 4 puntos.
 */
export type Region =
  | { type: "box"; points: [[number, number], [number, number]] }
  | { type: "polygon"; points: [number, number][]; aligned?: true };

/** Datos de la foto para medir un daño: los de `BladeGeometry` (sin eje, la fórmula por fila). */
export type MeasureCapture = BladeGeometry;

export type FindingMeasurements = {
  width_mm: number | null;
  length_mm: number | null;
  area_mm2: number | null;
  radius_m: number | null;
  /** Radio (m) del extremo del daño más cercano a la raíz. */
  radius_start_m: number | null;
  /** Radio (m) del extremo del daño más cercano a la punta. */
  radius_end_m: number | null;
};

/** Área (px²) por la fórmula del cordón de zapatos. */
export function polygonAreaPx(points: Pt[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

const clean = (n: number): number => Math.round(n * 1e6) / 1e6;

/** Radio guardado: redondeado a 0,01 m y nunca negativo. */
const radius2 = (r: number): number => Math.max(0, Math.round(r * 100) / 100);

/**
 * Medidas de un daño. Con eje (`hasAxis`), los vértices (las 4 esquinas del recuadro o los del
 * polígono) se pasan al plano de la pala: largo = rango de ℓ, ancho = rango de la transversal con
 * signo, área = polígono en (ℓ, c), y radios de inicio y fin `rc + min ℓ` y `rc + max ℓ`; si algún
 * vértice no proyecta, todo null. Sin eje, la fórmula actual (por filas y columnas de la foto).
 * El radio del daño es siempre el del centro de la caja de vértices en la foto.
 */
export function findingMeasurements(region: Region, cap: MeasureCapture): FindingMeasurements {
  const empty: FindingMeasurements = {
    width_mm: null,
    length_mm: null,
    area_mm2: null,
    radius_m: null,
    radius_start_m: null,
    radius_end_m: null,
  };
  const g = cap.gsd_mm_px;
  if (g == null || !(g > 0) || region.points.length === 0) return empty;

  const px: Pt[] = region.points.map(([x, y]) => ({ x: x * cap.width_px, y: y * cap.height_px }));
  const xs = px.map((p) => p.x);
  const ys = px.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  if (hasAxis(cap)) {
    const vertices: Pt[] =
      region.type === "box"
        ? [
            { x: minX, y: minY },
            { x: maxX, y: minY },
            { x: maxX, y: maxY },
            { x: minX, y: maxY },
          ]
        : px;
    const plane: Pt[] = [];
    for (const v of vertices) {
      const q = bladePlane(v, cap);
      if (q === null) return empty;
      plane.push({ x: q.long_mm, y: q.trans_signed_mm });
    }
    const ls = plane.map((q) => q.x);
    const cs = plane.map((q) => q.y);
    const minL = Math.min(...ls);
    const maxL = Math.max(...ls);
    const rcOk = cap.rc_m != null && Number.isFinite(cap.rc_m);
    const rCenter = rcOk ? radiusAtPoint({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, cap) : null;
    return {
      width_mm: clean(Math.max(...cs) - Math.min(...cs)),
      length_mm: clean(maxL - minL),
      area_mm2: clean(polygonAreaPx(plane)),
      radius_m: rCenter === null ? null : radius2(rCenter),
      radius_start_m: rcOk ? radius2(cap.rc_m! + minL / 1000) : null,
      radius_end_m: rcOk ? radius2(cap.rc_m! + maxL / 1000) : null,
    };
  }

  const w = maxX - minX;
  const h = maxY - minY;

  const area_mm2 = region.type === "polygon" ? polygonAreaPx(px) * g * g : w * g * (h * g);

  let radius_m: number | null = null;
  let radius_start_m: number | null = null;
  let radius_end_m: number | null = null;
  if (cap.rc_m != null) {
    const frame = { rc_m: cap.rc_m, gsd_mm_px: g, height_px: cap.height_px, tipAtTop: cap.tipAtTop };
    radius_m = radius2(radiusAtRow((minY + maxY) / 2, frame));
    const rTop = radiusAtRow(minY, frame);
    const rBottom = radiusAtRow(maxY, frame);
    radius_start_m = radius2(Math.min(rTop, rBottom));
    radius_end_m = radius2(Math.max(rTop, rBottom));
  }

  return { width_mm: clean(w * g), length_mm: clean(h * g), area_mm2: clean(area_mm2), radius_m, radius_start_m, radius_end_m };
}

// --- Medición temporal por 3 puntos (herramienta «Medir área» del visor) --------------------------

/** Las 4 esquinas consecutivas de un rectángulo (px del original). */
export type Corners = [Pt, Pt, Pt, Pt];

/** Distancia (px) de `p` a la recta que pasa por `a` y `b` (o a `a` si coinciden). */
export function distanceToLine(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) / len;
}

/**
 * Rectángulo (posiblemente girado) a partir de 3 clics en px del original: p1–p2 es un lado y la
 * distancia perpendicular de p3 a la recta p1–p2 es el otro. Esquinas en orden: p1, p2, p2+n, p1+n,
 * con n la componente de (p3 − p1) perpendicular a p1–p2. Si p1 y p2 coinciden, el rectángulo es nulo.
 */
export function rectangleFrom3Points(p1: Pt, p2: Pt, p3: Pt): Corners {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return [p1, p2, p2, p1];
  const vx = p3.x - p1.x;
  const vy = p3.y - p1.y;
  const t = (vx * dx + vy * dy) / len2;
  const n = { x: vx - t * dx, y: vy - t * dy };
  return [p1, p2, { x: p2.x + n.x, y: p2.y + n.y }, { x: p1.x + n.x, y: p1.y + n.y }];
}

export type RectangleMeasurements = { longitudinal_mm: number; transversal_mm: number; area_mm2: number };

/**
 * De los lados p1–p2 (`s1`) y p1–p4 (`s2`), con `y` la componente a lo largo de la pala, devuelve
 * [longitudinal, transversal]: longitudinal es el lado más cerca de esa dirección. Empate exacto a
 * 45°: gana el lado con más recorrido a lo largo y, si también empatan, p1–p2. Un lado nulo toma la
 * dirección perpendicular al otro, así que un lado de través nunca es longitudinal.
 */
function longitudinalFirst(s1: Pt, s2: Pt): [number, number] {
  const l1 = Math.hypot(s1.x, s1.y);
  const l2 = Math.hypot(s2.x, s2.y);
  const along1 = Math.abs(s1.y);
  const along2 = Math.abs(s2.y);
  // Dirección de un lado nulo: la perpendicular del otro (lado a lo largo si los dos son nulos).
  if (l1 === 0) s1 = l2 === 0 ? { x: 0, y: 1 } : { x: -s2.y, y: s2.x };
  if (l2 === 0) s2 = l1 === 0 ? { x: 1, y: 0 } : { x: -s1.y, y: s1.x };
  // |cos| con la dirección de la pala, sin dividir por cero.
  const v1 = Math.abs(s1.y) / Math.hypot(s1.x, s1.y);
  const v2 = Math.abs(s2.y) / Math.hypot(s2.x, s2.y);
  const EPS = 1e-9;
  const firstIsLon = Math.abs(v1 - v2) > EPS ? v1 > v2 : along1 >= along2;
  return firstIsLon ? [l1, l2] : [l2, l1];
}

/**
 * Medidas de un rectángulo de 4 esquinas consecutivas (px del original) con el GSD en mm/px.
 * Sin `geom` (o sin eje): longitudinal es el lado cuya dirección está más cerca de la vertical de la
 * foto y transversal el otro (empates y lados nulos: ver `longitudinalFirst`). Con eje: las esquinas
 * se pasan al plano de la pala; longitudinal es el lado más cerca del eje de la pala y el área es la
 * del cuadrilátero proyectado; null si alguna esquina no proyecta.
 */
export function rectangleMeasurements(corners: Corners, gsd_mm_px: number): RectangleMeasurements;
export function rectangleMeasurements(corners: Corners, gsd_mm_px: number, geom: BladeGeometry | undefined): RectangleMeasurements | null;
export function rectangleMeasurements(corners: Corners, gsd_mm_px: number, geom?: BladeGeometry): RectangleMeasurements | null {
  if (geom !== undefined && hasAxis(geom)) {
    const g = { ...geom, gsd_mm_px };
    const plane: Pt[] = [];
    for (const c of corners) {
      const q = bladePlane(c, g);
      if (q === null) return null;
      // x = transversal, y = a lo largo de la pala (mm).
      plane.push({ x: q.trans_signed_mm, y: q.long_mm });
    }
    const [a, b, , d] = plane as Corners;
    const [lon, tra] = longitudinalFirst({ x: b.x - a.x, y: b.y - a.y }, { x: d.x - a.x, y: d.y - a.y });
    return { longitudinal_mm: clean(lon), transversal_mm: clean(tra), area_mm2: clean(polygonAreaPx(plane)) };
  }
  const [a, b, , d] = corners;
  const s1 = { x: b.x - a.x, y: b.y - a.y };
  const s2 = { x: d.x - a.x, y: d.y - a.y };
  const [lon, tra] = longitudinalFirst(s1, s2);
  return {
    longitudinal_mm: clean(lon * gsd_mm_px),
    transversal_mm: clean(tra * gsd_mm_px),
    area_mm2: clean(Math.hypot(s1.x, s1.y) * Math.hypot(s2.x, s2.y) * gsd_mm_px * gsd_mm_px),
  };
}

// --- Distancia entre 2 puntos (herramienta «Medir distancia» del visor) ---------------------------

export type SegmentKind = "longitudinal" | "transversal" | "diagonal";
export type SegmentMeasurement = { distance_mm: number; kind: SegmentKind };

/** Hasta este ángulo (°) con la dirección de la pala el segmento es longitudinal; desde 90 − esto, transversal. */
export const SEGMENT_AXIS_TOLERANCE_DEG = 15;

/** Tipo de un segmento por sus recorridos a lo largo (`along`) y de través (`across`) de la pala. */
function segmentKind(along: number, across: number): SegmentKind {
  const deg = (Math.atan2(Math.abs(across), Math.abs(along)) * 180) / Math.PI; // 0° a lo largo, 90° de través
  const EPS = 1e-9;
  return deg <= SEGMENT_AXIS_TOLERANCE_DEG + EPS ? "longitudinal" : deg >= 90 - SEGMENT_AXIS_TOLERANCE_DEG - EPS ? "transversal" : "diagonal";
}

/**
 * Distancia (mm) entre 2 puntos en px del original con el GSD en mm/px, y su tipo según el ángulo con
 * la pala: ≤ 15° longitudinal, ≥ 75° transversal y, entre medias, diagonal. Los límites exactos (15° y
 * 75°) cuentan como longitudinal y transversal. Dos puntos iguales dan 0 mm y «longitudinal».
 * Sin `geom` (o sin eje), la pala es la vertical de la foto. Con eje, la distancia se mide en el plano
 * de la pala y el ángulo es respecto a su eje; null si algún punto no proyecta.
 */
export function segmentMeasurement(p1: Pt, p2: Pt, gsd_mm_px: number): SegmentMeasurement;
export function segmentMeasurement(p1: Pt, p2: Pt, gsd_mm_px: number, geom: BladeGeometry | undefined): SegmentMeasurement | null;
export function segmentMeasurement(p1: Pt, p2: Pt, gsd_mm_px: number, geom?: BladeGeometry): SegmentMeasurement | null {
  if (geom !== undefined && hasAxis(geom)) {
    const g = { ...geom, gsd_mm_px };
    const q1 = bladePlane(p1, g);
    const q2 = bladePlane(p2, g);
    if (q1 === null || q2 === null) return null;
    const dl = q2.long_mm - q1.long_mm;
    const dc = q2.trans_signed_mm - q1.trans_signed_mm;
    return { distance_mm: clean(Math.hypot(dl, dc)), kind: segmentKind(dl, dc) };
  }
  const dx = Math.abs(p2.x - p1.x);
  const dy = Math.abs(p2.y - p1.y);
  return { distance_mm: clean(Math.hypot(dx, dy) * gsd_mm_px), kind: segmentKind(dy, dx) };
}
