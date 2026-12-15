import { axisDirection, radiusAtPoint, type BladeGeometry } from "./frame";
import { radiusAtRow, rowAtRadius, type BladeFrame } from "./radius";
import { imageToScreen, normDeg, screenToImage, type Pt, type ViewState } from "./transform";

const TARGET_PX_BETWEEN_TICKS = 80;
const MARGIN_PX = 50;

/**
 * Paso (m) entre marcas: 1·2·5·10 × 10ⁿ, para unos 80 px de pantalla entre marcas.
 * Devuelve NaN si `zoom` o `gsd_mm_px` no son positivos (no hay escala válida).
 */
export function rulerStep(zoom: number, gsd_mm_px: number): number {
  if (!(zoom > 0) || !(gsd_mm_px > 0)) return NaN;
  const t = (TARGET_PX_BETWEEN_TICKS / zoom) * (gsd_mm_px / 1000);
  const m = Math.pow(10, Math.floor(Math.log10(t)));
  const q = t / m;
  if (q <= 1) return m;
  if (q <= 2) return 2 * m;
  if (q <= 5) return 5 * m;
  return 10 * m;
}

export type RulerTick = { y: number; r_m: number; label: string };

/**
 * Marcas de la regla en filas de pantalla. Solo es válida con la vista sin girar
 * (múltiplo de 360°); con rotación no hay regla.
 */
export function rulerTicks(v: ViewState, f: BladeFrame): RulerTick[] {
  if (normDeg(v.rotationDeg) !== 0) return [];
  if (!(f.gsd_mm_px > 0) || !(v.zoom > 0)) return [];

  const lo = -MARGIN_PX;
  const hi = v.containerH + MARGIN_PX;
  const radiusAtScreenY = (y: number): number =>
    radiusAtRow(screenToImage({ x: v.containerW / 2, y }, v).y, f);
  const rA = radiusAtScreenY(lo);
  const rB = radiusAtScreenY(hi);
  const step = rulerStep(v.zoom, f.gsd_mm_px);
  const kMin = Math.ceil(Math.min(rA, rB) / step);
  const kMax = Math.floor(Math.max(rA, rB) / step);

  const ticks: RulerTick[] = [];
  for (let k = kMin; k <= kMax; k++) {
    const r_m = k * step;
    const y = imageToScreen({ x: v.imageW / 2, y: rowAtRadius(r_m, f) }, v).y;
    if (y < lo || y > hi) continue;
    ticks.push({ y, r_m, label: String(Math.round(r_m * 1000)) });
  }
  return ticks;
}

export type HorizontalRulerTick = { x: number; offset_mm: number; label: string };

/**
 * Marcas de la regla inferior en columnas de pantalla: 0 en la columna central de la foto (x = W/2)
 * y la distancia en mm hacia los dos lados, siempre positiva (|x − W/2|·GSD). Mismo paso 1·2·5·10
 * (unos 80 px). Solo con la vista sin girar; sin GSD o con giro no hay marcas. `offset_mm` lleva el signo
 * (negativo a la izquierda) para identificar cada marca; la etiqueta no.
 */
export function horizontalRulerTicks(v: ViewState, gsd_mm_px: number): HorizontalRulerTick[] {
  if (normDeg(v.rotationDeg) !== 0) return [];
  if (!(gsd_mm_px > 0) || !(v.zoom > 0)) return [];

  const lo = -MARGIN_PX;
  const hi = v.containerW + MARGIN_PX;
  const cx = v.imageW / 2;
  const mmAtScreenX = (x: number): number => (screenToImage({ x, y: v.containerH / 2 }, v).x - cx) * gsd_mm_px;
  const step_mm = rulerStep(v.zoom, gsd_mm_px) * 1000;
  const kMin = Math.ceil(mmAtScreenX(lo) / step_mm);
  const kMax = Math.floor(mmAtScreenX(hi) / step_mm);

  const ticks: HorizontalRulerTick[] = [];
  for (let k = kMin; k <= kMax; k++) {
    const offset_mm = Math.round(k * step_mm * 1e6) / 1e6;
    const x = imageToScreen({ x: cx + offset_mm / gsd_mm_px, y: v.imageH / 2 }, v).x;
    if (x < lo || x > hi) continue;
    ticks.push({ x, offset_mm: offset_mm === 0 ? 0 : offset_mm, label: String(Math.round(Math.abs(offset_mm))) });
  }
  return ticks;
}

export type AxisRulerTick = { a: Pt; b: Pt; r_m: number; label: string };

/** Media longitud (px de pantalla) de cada marca de la regla del eje. */
const AXIS_TICK_HALF_PX = 7;
/** Separación mínima en pantalla entre marcas (solo actúa con perspectiva muy fuerte, cerca del horizonte). */
const AXIS_MIN_GAP_PX = 24;
const AXIS_SAMPLES = 64;
const BISECT_STEPS = 48;
/** Componentes menores que esto son error de redondeo (cos 90° ≈ 6e-17): se dejan en 0. */
const snap = (n: number): number => (Math.abs(n) < 1e-9 ? 0 : n);

/**
 * Marcas de la regla del eje de la pala, en px de pantalla: sobre la recta que pasa por el centro de
 * la foto en la dirección raíz → punta (`axisDirection`), cada `rulerStep` metros de radio, y
 * perpendiculares al eje. Se calcula en la foto y se pasa a pantalla con `imageToScreen`, así que vale
 * con cualquier giro de la vista. El radio de cada marca es `radiusAtPoint` de su punto medio (la
 * perspectiva hace que la separación en pantalla no sea uniforme). Vacía sin radio o sin GSD.
 */
export function axisRulerTicks(v: ViewState, g: BladeGeometry): AxisRulerTick[] {
  if (g.rc_m == null || !Number.isFinite(g.rc_m)) return [];
  const gsd = g.gsd_mm_px;
  if (gsd == null || !(gsd > 0) || !(v.zoom > 0)) return [];

  const u = axisDirection(g);
  const c = { x: g.width_px / 2, y: g.height_px / 2 };
  const at = (s: number): Pt => ({ x: c.x + s * u.x, y: c.y + s * u.y });
  const radius = (s: number): number | null => radiusAtPoint(at(s), g);

  // Tramo de la recta que puede verse: proyección de las esquinas de la pantalla (con margen) sobre el eje.
  const lo = -MARGIN_PX;
  const corners = [
    { x: lo, y: lo },
    { x: v.containerW + MARGIN_PX, y: lo },
    { x: v.containerW + MARGIN_PX, y: v.containerH + MARGIN_PX },
    { x: lo, y: v.containerH + MARGIN_PX },
  ].map((p) => {
    const q = screenToImage(p, v);
    return (q.x - c.x) * u.x + (q.y - c.y) * u.y;
  });
  // …y dentro de la foto (sin marcas sobre el fondo cuando se aleja la vista).
  const half = (extent: number, comp: number): number => (Math.abs(comp) > 1e-12 ? extent / 2 / Math.abs(comp) : Infinity);
  const sImg = Math.min(half(g.width_px, u.x), half(g.height_px, u.y));
  const s0 = Math.max(Math.min(...corners), -sImg);
  const s1 = Math.min(Math.max(...corners), sImg);
  if (!(s1 > s0)) return [];

  // Donde el punto proyecta, la recta da un solo intervalo (cono convexo): se busca con muestras y bisección.
  const ss = Array.from({ length: AXIS_SAMPLES + 1 }, (_, i) => s0 + ((s1 - s0) * i) / AXIS_SAMPLES);
  const ok = ss.map((s) => radius(s) !== null);
  const iLo = ok.indexOf(true);
  if (iLo < 0) return [];
  const iHi = ok.lastIndexOf(true);
  const edge = (bad: number, good: number): number => {
    for (let i = 0; i < BISECT_STEPS; i++) {
      const m = (bad + good) / 2;
      if (radius(m) !== null) good = m;
      else bad = m;
    }
    return good;
  };
  const sLo = iLo > 0 ? edge(ss[iLo - 1]!, ss[iLo]!) : ss[iLo]!;
  const sHi = iHi < AXIS_SAMPLES ? edge(ss[iHi + 1]!, ss[iHi]!) : ss[iHi]!;
  const rLo = radius(sLo);
  const rHi = radius(sHi);
  if (rLo === null || rHi === null || !(rHi >= rLo)) return [];

  // El radio crece hacia la punta (s creciente, rHi ≥ rLo); se invierte por bisección (la relación es monótona).
  const sAtRadius = (r: number): number => {
    let a = sLo;
    let b = sHi;
    for (let i = 0; i < BISECT_STEPS; i++) {
      const m = (a + b) / 2;
      const rm = radius(m);
      if (rm === null) break;
      if (rm < r) a = m;
      else b = m;
    }
    return (a + b) / 2;
  };

  const phi = (v.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  // Dirección del eje en pantalla (giro de la vista) y su perpendicular.
  const d = { x: u.x * cos - u.y * sin, y: u.x * sin + u.y * cos };
  const nx = snap(-d.y) * AXIS_TICK_HALF_PX;
  const ny = snap(d.x) * AXIS_TICK_HALF_PX;

  const step = rulerStep(v.zoom, gsd);
  const ticks: AxisRulerTick[] = [];
  // Marca actual = j·pitch; el paso `pitch` es step salvo donde la perspectiva amontona las marcas.
  let pitch = step;
  let j = Math.ceil(rLo / step);
  while (j * pitch <= rHi) {
    const r_m = j * pitch;
    const s = sAtRadius(r_m);
    const m = imageToScreen(at(s), v);
    if (m.x >= lo && m.x <= v.containerW + MARGIN_PX && m.y >= lo && m.y <= v.containerH + MARGIN_PX) {
      ticks.push({ a: { x: m.x - nx, y: m.y - ny }, b: { x: m.x + nx, y: m.y + ny }, r_m, label: String(Math.round(r_m * 1000)) });
    }
    // La siguiente marca, al menos AXIS_MIN_GAP_PX más allá en pantalla: donde se amontonan, el paso
    // crece a step·2, step·5, step·10… y la marca cae en un múltiplo redondo de ese paso.
    const sNext = s + AXIS_MIN_GAP_PX / v.zoom;
    if (!(sNext < sHi)) break;
    const rNext = radius(sNext);
    if (rNext === null) break;
    pitch = step * niceFactor((rNext - r_m) / step);
    const jNext = Math.ceil(rNext / pitch - 1e-9);
    j = jNext * pitch > r_m ? jNext : Math.floor(r_m / pitch + 1e-9) + 1;
  }
  return ticks;
}

/** El menor de 1, 2, 5, 10, 20, 50… que sea ≥ q (1 si q ≤ 1). */
function niceFactor(q: number): number {
  if (!(q > 1)) return 1;
  for (let p = 1; ; p *= 10) for (const b of [1, 2, 5]) if (b * p >= q - 1e-9) return b * p;
}
