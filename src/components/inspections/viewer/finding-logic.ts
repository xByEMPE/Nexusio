import { axisDirection, hasAxis, type BladeGeometry, type Pt, type Region } from "@/lib/blade";
import { HISTORY_FIELD_LABEL as FIELD_LABEL } from "@/lib/inspections/history";
import { groupInt, type Size } from "./viewer-logic";

/** Lógica pura de daños del visor (formas, asas, otras caras, modelo 2D, formatos); probada con Vitest. */

export const MIN_POLYGON_POINTS = 3;
export const HANDLE_HIT_PX = 10;
/** Desplazamiento mínimo (px de pantalla) para que apoyar el puntero sobre un asa cuente como arrastre. */
export const HANDLE_DRAG_PX = 4;
export const FACES = ["LE", "PS", "TE", "SS"] as const;
export type Face = (typeof FACES)[number];

export const STATUS_LABEL = { detected: "Detectado (IA)", confirmed: "Confirmado", dismissed: "Descartado" } as const;
export type FindingStatus = keyof typeof STATUS_LABEL;

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const norm = (p: Pt, size: Size): [number, number] => [round6(clamp01(p.x / size.w)), round6(clamp01(p.y / size.h))];

/** Vértices editables en px del original: el recuadro conserva sus 2 esquinas. */
export function regionPoints(region: Region, size: Size): Pt[] {
  return region.points.map(([x, y]) => ({ x: x * size.w, y: y * size.h }));
}

/** Contorno cerrado en px del original (el recuadro da sus 4 esquinas; el alineado ya guarda las suyas). */
export function regionOutline(region: Region, size: Size): Pt[] {
  const pts = regionPoints(region, size);
  if (region.type !== "box") return pts;
  const [a, b] = pts as [Pt, Pt];
  return [
    { x: a.x, y: a.y },
    { x: b.x, y: a.y },
    { x: b.x, y: b.y },
    { x: a.x, y: b.y },
  ];
}

// --- Recuadro alineado con la pala --------------------------------------------------------------

/** Ángulo mínimo |α| del eje en la foto para que el recuadro nuevo se alinee con la pala. */
export const ALIGNED_MIN_DEG = 1;
/** Holgura (px del original) al comprobar que un recuadro alineado cabe en la foto. */
const FIT_EPS_PX = 1e-6;

/**
 * Rectángulo con `p1` y `p2` como esquinas opuestas y lados paralelo y perpendicular a `axis`
 * (no hace falta que sea unitario). Orden: `p1`, sobre el eje desde `p1`, `p2`, sobre la perpendicular.
 * Todo en px: en coordenadas normalizadas de una foto no cuadrada no sería un rectángulo.
 */
export function alignedBox(p1: Pt, p2: Pt, axis: Pt): [Pt, Pt, Pt, Pt] {
  const n = Math.hypot(axis.x, axis.y);
  const u = n > 0 ? { x: axis.x / n, y: axis.y / n } : { x: 1, y: 0 };
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const a = dx * u.x + dy * u.y; // a lo largo del eje
  const b = -dx * u.y + dy * u.x; // a lo largo de la perpendicular v = (−u.y, u.x)
  return [
    { x: p1.x, y: p1.y },
    { x: p1.x + a * u.x, y: p1.y + a * u.y },
    { x: p2.x, y: p2.y },
    { x: p1.x - b * u.y, y: p1.y + b * u.x },
  ];
}

/**
 * Eje (dirección raíz → punta en la foto) con el que alinear los recuadros nuevos: solo si la captura
 * trae el eje y la pala sale inclinada más de `ALIGNED_MIN_DEG`. null (recuadro recto) en Standard.
 */
export function boxAxisFor(g: BladeGeometry): Pt | null {
  if (!hasAxis(g) || !(Math.abs(g.axisImageDeg!) > ALIGNED_MIN_DEG)) return null;
  return axisDirection(g);
}

/** true si los 4 vértices (px del original) caen dentro de la foto. */
function fitsPhoto(q: Pt[], size: Size): boolean {
  return q.every((p) => p.x >= -FIT_EPS_PX && p.y >= -FIT_EPS_PX && p.x <= size.w + FIT_EPS_PX && p.y <= size.h + FIT_EPS_PX);
}

/**
 * Normaliza un rectángulo en px sin redondear: redondear a 6 decimales por separado en x e y
 * torcería los ángulos rectos. null si no cabe en la foto (no se recorta: dejaría de ser rectángulo).
 */
function alignedRegion(q: Pt[], size: Size): Region | null {
  if (!fitsPhoto(q, size)) return null;
  return { type: "polygon", aligned: true, points: q.map((p) => [clamp01(p.x / size.w), clamp01(p.y / size.h)] as [number, number]) };
}

/** Dirección de un lado del recuadro alineado (px): el más largo de dos contiguos, girado si hace falta. */
function regionAxis(q: Pt[]): Pt | null {
  const s1 = { x: q[1]!.x - q[0]!.x, y: q[1]!.y - q[0]!.y };
  const s2 = { x: q[2]!.x - q[1]!.x, y: q[2]!.y - q[1]!.y };
  const l1 = Math.hypot(s1.x, s1.y);
  const l2 = Math.hypot(s2.x, s2.y);
  if (!(Math.max(l1, l2) > 0)) return null;
  // s2 es perpendicular a s1: girado 90° da la misma familia de lados.
  return l1 >= l2 ? s1 : { x: -s2.y, y: s2.x };
}

/** Región normalizada (0–1) desde puntos en px del original; el recuadro queda como [mín, máx]. */
export function toRegion(type: Region["type"], pts: Pt[], size: Size): Region;
/**
 * Con `axis`, el recuadro (2 esquinas opuestas) se guarda como polígono `aligned` de 4 vértices
 * alineado con la pala; null si no cabe en la foto. Sin `axis`, como la forma de 3 argumentos.
 */
export function toRegion(type: Region["type"], pts: Pt[], size: Size, opts: { axis?: Pt }): Region | null;
export function toRegion(type: Region["type"], pts: Pt[], size: Size, opts?: { axis?: Pt }): Region | null {
  if (type === "box" && opts?.axis) {
    const [a, b] = pts as [Pt, Pt];
    return alignedRegion(alignedBox(a, b, opts.axis), size);
  }
  if (type === "box") {
    const [a, b] = pts as [Pt, Pt];
    const lo = norm({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, size);
    const hi = norm({ x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) }, size);
    return { type: "box", points: [lo, hi] };
  }
  return { type: "polygon", points: pts.map((p) => norm(p, size)) };
}

/**
 * Mueve el vértice `i` (en un recuadro, una de sus 2 esquinas) a `p` (px del original).
 * En un recuadro alineado rehace el rectángulo entre la esquina opuesta (que no se mueve) y `p`, con
 * la orientación de sus propios lados; el vértice conserva su índice. Si no cabe en la foto, se
 * rechaza y devuelve `region` tal cual.
 */
export function moveVertex(region: Region, i: number, p: Pt, size: Size): Region {
  const pts = regionPoints(region, size);
  if (i < 0 || i >= pts.length) return region;
  if (region.type === "polygon" && region.aligned && pts.length === 4) {
    const axis = regionAxis(pts);
    if (!axis) return region;
    const opp = (i + 2) % 4;
    const [, r1, r2, r3] = alignedBox(pts[opp]!, p, axis);
    // Orden cíclico opp → r1 → p → r3, colocado de modo que `p` quede en el índice `i`.
    const q = [...pts];
    q[(i + 3) % 4] = r1;
    q[i] = r2;
    q[(i + 1) % 4] = r3;
    const next = alignedRegion(q, size);
    if (!next) return region;
    // La esquina opuesta se copia tal cual (sin el ida y vuelta a px).
    const [ox, oy] = region.points[opp]!;
    next.points[opp] = [ox, oy];
    return next;
  }
  pts[i] = p;
  return toRegion(region.type, pts, size);
}

/** Las asas solo se muestran (y se pueden tomar) con «Mover», permiso de edición y sin herramienta térmica activa. */
export function handlesEnabled(o: { canEdit: boolean; hasSelection: boolean; tool: string; thermalToolActive: boolean }): boolean {
  return o.canEdit && o.hasSelection && o.tool === "move" && !o.thermalToolActive;
}

/** Si el puntero se alejó del punto de apoyo más del umbral (px de pantalla): solo entonces es un arrastre. */
export function handleDragMoved(start: Pt, p: Pt, threshold = HANDLE_DRAG_PX): boolean {
  return Math.hypot(p.x - start.x, p.y - start.y) > threshold;
}

/**
 * Arrastre de un asa: el vértice `i` se desplaza lo mismo que el puntero (`p − start`, px del original),
 * en vez de saltar al cursor; así apoyar el puntero cerca del asa no la mueve.
 */
export function dragVertex(region: Region, i: number, start: Pt, p: Pt, size: Size): Region {
  const v = regionPoints(region, size)[i];
  if (!v) return region;
  if (region.type === "polygon" && region.aligned && p.x === start.x && p.y === start.y) return region;
  return moveVertex(region, i, { x: v.x + (p.x - start.x), y: v.y + (p.y - start.y) }, size);
}

/** Índice del asa más cercana a `p` (px de pantalla) dentro de `radius`; null si ninguna. */
export function nearestHandle(handles: Pt[], p: Pt, radius = HANDLE_HIT_PX): number | null {
  let best: number | null = null;
  let bestD = radius;
  handles.forEach((h, i) => {
    const d = Math.hypot(h.x - p.x, h.y - p.y);
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

export function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function outlineArea(poly: Pt[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** Daño bajo el punto (px del original): si hay varios, el de menor área (el más pequeño queda encima). */
export function hitFinding(list: { id: string; region: Region | null }[], p: Pt, size: Size): string | null {
  let best: { id: string; area: number } | null = null;
  for (const f of list) {
    if (!f.region) continue;
    const poly = regionOutline(f.region, size);
    if (!pointInPolygon(p, poly)) continue;
    const area = outlineArea(poly);
    if (!best || area < best.area) best = { id: f.id, area };
  }
  return best?.id ?? null;
}

type FacePhoto = { id: string; blade: string | null; face: string | null; radius_center_m: number | null };

/**
 * Para cada otra cara de la misma pala, la foto con `min |radio − r_actual|`.
 * Sin pala, cara o radio en la foto actual no hay comparación posible (lista vacía).
 */
export function closestByFace<T extends FacePhoto>(photos: T[], current: FacePhoto): { face: Face; photo: T }[] {
  const r = current.radius_center_m;
  if (!current.blade || !current.face || r == null) return [];
  const out: { face: Face; photo: T }[] = [];
  for (const face of FACES) {
    if (face === current.face) continue;
    let best: T | null = null;
    for (const p of photos) {
      if (p.blade !== current.blade || p.face !== face || p.radius_center_m == null) continue;
      if (!best || Math.abs(p.radius_center_m - r) < Math.abs(best.radius_center_m! - r)) best = p;
    }
    if (best) out.push({ face, photo: best });
  }
  return out;
}

/** Posición vertical en el modelo 2D: `y(r) = y_root − (r/L)·(y_root − y_tip)`, con r limitado a [0, L]. */
export function bladeY(r: number, L: number, yRoot: number, yTip: number): number {
  if (!(L > 0)) return yRoot;
  const t = Math.min(1, Math.max(0, r / L));
  return yRoot - t * (yRoot - yTip);
}

/** Largo de pala para el modelo: el de la inspección o, si falta, el mayor radio conocido. */
export function modelLength(bladeLengthM: number | null, radii: (number | null)[]): number | null {
  if (bladeLengthM != null && bladeLengthM > 0) return bladeLengthM;
  const known = radii.filter((r): r is number => r != null && r > 0);
  return known.length ? Math.max(...known) : null;
}

// --- Formatos ------------------------------------------------------------------------------------

export const fmtMm = (n: number | null): string => (n == null ? "—" : `${groupInt(n)} mm`);
export const fmtArea = (n: number | null): string => (n == null ? "—" : `${groupInt(n)} mm²`);
export const fmtRadius = (m: number | null): string => (m == null ? "—" : `${m.toFixed(2)} m`);
export const fmtGsd = (g: number | null): string => (g == null ? "—" : `${g.toFixed(3)} mm/px`);

export function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" });
}

export function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("es-MX", { dateStyle: "medium" });
}

// --- Comentarios ---------------------------------------------------------------------------------

export type Me = { id: string; isAdmin: boolean };

export const canEditComment = (c: { author_id: string }, me: Me, canComment: boolean): boolean => canComment && c.author_id === me.id;
/** El autor borra el suyo; el admin, cualquiera. */
export const canDeleteComment = (c: { author_id: string }, me: Me, canComment: boolean): boolean =>
  me.isAdmin || (canComment && c.author_id === me.id);

// --- Historial -----------------------------------------------------------------------------------

type JsonRecord = Record<string, unknown> | null;

function valueText(field: string, v: unknown, typeLabels: Record<string, string>): string {
  if (v == null || v === "") return "—";
  switch (field) {
    case "type_id":
      return typeLabels[String(v)] ?? "otro tipo";
    case "severity":
      return `Cat ${v}`;
    case "status":
      return STATUS_LABEL[v as FindingStatus] ?? String(v);
    case "region":
      return "modificada";
    case "width_mm":
    case "length_mm":
      return fmtMm(Number(v));
    case "area_mm2":
      return fmtArea(Number(v));
    case "radius_m":
    case "radius_start_m":
    case "radius_end_m":
      return fmtRadius(Number(v));
    case "gsd_mm_px_used":
      return fmtGsd(Number(v));
    case "client_reviewed_at":
      return fmtDateTime(String(v));
    default:
      return String(v);
  }
}

/** Líneas legibles de una fila de `change_log` de un daño (solo los campos con etiqueta). */
export function historyLines(action: string, oldRow: JsonRecord, newRow: JsonRecord, typeLabels: Record<string, string>): string[] {
  if (action === "insert") {
    const n = newRow ?? {};
    return [`Creado: ${valueText("type_id", n.type_id, typeLabels)} · ${valueText("severity", n.severity, typeLabels)} · ${valueText("status", n.status, typeLabels)}`];
  }
  if (action === "delete") return ["Eliminado"];
  const o = oldRow ?? {};
  const n = newRow ?? {};
  const lines: string[] = [];
  for (const field of Object.keys(FIELD_LABEL)) {
    if (!(field in n) && !(field in o)) continue;
    if (field === "region") {
      lines.push("Región: vértices movidos");
      continue;
    }
    lines.push(`${FIELD_LABEL[field]}: ${valueText(field, o[field], typeLabels)} → ${valueText(field, n[field], typeLabels)}`);
  }
  return lines;
}
