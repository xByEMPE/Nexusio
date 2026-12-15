import { radiusAtRow } from "./radius";
import type { Pt } from "./transform";

/** Geometría de una foto para proyectar píxeles al plano de la pala. */
export type BladeGeometry = {
  rc_m: number | null;
  gsd_mm_px: number | null;
  width_px: number;
  height_px: number;
  axisImageDeg: number | null;
  axisViewDeg: number | null;
  focalPx: number | null;
  tipAtTop: boolean;
};

const RAD = Math.PI / 180;
type V3 = [number, number, number];
const dot = (u: V3, v: V3): number => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
const cross = (u: V3, v: V3): V3 => [
  u[1] * v[2] - u[2] * v[1],
  u[2] * v[0] - u[0] * v[2],
  u[0] * v[1] - u[1] * v[0],
];

/** true si la captura trae los tres datos del eje (los tres finitos y en rango). */
export function hasAxis(g: BladeGeometry): boolean {
  const { axisImageDeg: a, axisViewDeg: v, focalPx: f } = g;
  if (a == null || v == null || f == null) return false;
  if (!Number.isFinite(a) || !Number.isFinite(v) || !Number.isFinite(f)) return false;
  return a > -180 && a <= 180 && v > 0 && v < 180 && f > 0;
}

/**
 * Posición sobre la pala de un píxel `p` (px del original, origen arriba a la izquierda),
 * respecto al centro de la foto, con la transversal con signo (positivo hacia `b = n × a`).
 * null si no hay GSD o el rayo no corta el plano.
 */
export function bladePlane(p: Pt, g: BladeGeometry): { long_mm: number; trans_signed_mm: number } | null {
  const gsd = g.gsd_mm_px;
  if (gsd == null || !Number.isFinite(gsd) || gsd <= 0) return null;
  const x = p.x - g.width_px / 2;
  const y = p.y - g.height_px / 2;
  if (!hasAxis(g)) {
    const s = g.tipAtTop ? 1 : -1;
    return { long_mm: -s * y * gsd, trans_signed_mm: x * gsd };
  }
  const al = g.axisImageDeg! * RAD;
  const ph = g.axisViewDeg! * RAD;
  const F = g.focalPx!;
  const a: V3 = [Math.sin(ph) * Math.sin(al), -Math.sin(ph) * Math.cos(al), Math.cos(ph)];
  // n = normalizar((0,0,1) − cos φ·a), en forma cerrada (ya es unitario).
  const n: V3 = [-Math.cos(ph) * Math.sin(al), Math.cos(ph) * Math.cos(al), Math.sin(ph)];
  const b = cross(n, a);
  const d = F * gsd;
  const rho: V3 = [x, y, F];
  const rn = dot(rho, n);
  // Rayo a menos de ~5,7° del plano de la pala: la proyección se dispara, sin medida.
  if (!(rn >= 0.1 * Math.hypot(x, y, F))) return null;
  const t = (d * n[2]) / rn;
  const X: V3 = [t * x, t * y, t * F];
  const D: V3 = [X[0], X[1], X[2] - d];
  const long_mm = dot(D, a);
  const trans_signed_mm = dot(D, b);
  if (!Number.isFinite(long_mm) || !Number.isFinite(trans_signed_mm)) return null;
  return { long_mm, trans_signed_mm };
}

/** Como `bladePlane`, con la transversal en valor absoluto. */
export function bladePoint(p: Pt, g: BladeGeometry): { long_mm: number; trans_mm: number } | null {
  const r = bladePlane(p, g);
  return r === null ? null : { long_mm: r.long_mm, trans_mm: Math.abs(r.trans_signed_mm) };
}

/** Radio (m) del píxel, sin redondear ni recortar. null si falta rc_m o bladePoint. */
export function radiusAtPoint(p: Pt, g: BladeGeometry): number | null {
  if (g.rc_m == null || !Number.isFinite(g.rc_m)) return null;
  const gsd = g.gsd_mm_px;
  if (gsd == null || !Number.isFinite(gsd) || gsd <= 0) return null;
  // Sin eje: la fórmula exacta de siempre, bit a bit.
  if (!hasAxis(g)) return radiusAtRow(p.y, { rc_m: g.rc_m, gsd_mm_px: gsd, height_px: g.height_px, tipAtTop: g.tipAtTop });
  const r = bladePoint(p, g);
  if (r === null) return null;
  // long_mm va raíz → punta (con o sin eje), y el radio crece hacia la punta.
  return g.rc_m + r.long_mm / 1000;
}

/** Dirección unitaria raíz → punta en la foto (x derecha, y abajo). */
export function axisDirection(g: BladeGeometry): Pt {
  if (!hasAxis(g)) return { x: 0, y: g.tipAtTop ? -1 : 1 };
  const al = g.axisImageDeg! * RAD;
  return { x: Math.sin(al), y: -Math.cos(al) };
}
