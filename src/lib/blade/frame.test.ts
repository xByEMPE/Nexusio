import { describe, expect, test } from "vitest";
import vectors from "../../contracts/__fixtures__/blade-projection-vectors.json";
import { axisDirection, bladePlane, bladePoint, hasAxis, radiusAtPoint, type BladeGeometry } from "./frame";
import { radiusAtRow } from "./radius";

const W = 8000;
const H = 6000;
const base: BladeGeometry = {
  rc_m: 30,
  gsd_mm_px: 1.1,
  width_px: W,
  height_px: H,
  axisImageDeg: null,
  axisViewDeg: null,
  focalPx: null,
  tipAtTop: true,
};
const withAxis = (alpha: number, phi: number, f: number, g = 1): BladeGeometry => ({
  ...base,
  gsd_mm_px: g,
  axisImageDeg: alpha,
  axisViewDeg: phi,
  focalPx: f,
});

describe("vectores de proyección", () => {
  for (const v of vectors) {
    test(`x=${v.x} y=${v.y} α=${v.alpha} φ=${v.phi}`, () => {
      const r = bladePoint({ x: v.x + W / 2, y: v.y + H / 2 }, withAxis(v.alpha, v.phi, v.focal_px, v.gsd));
      expect(r).not.toBeNull();
      expect(r!.long_mm).toBeCloseTo(v.long_mm, 2);
      expect(r!.trans_mm).toBeCloseTo(v.trans_mm, 2);
    });
  }
});

describe("hasAxis", () => {
  test("verdadero con los tres datos", () => {
    expect(hasAxis(withAxis(10, 80, 9000))).toBe(true);
  });
  test("falso si falta uno o no es finito", () => {
    expect(hasAxis({ ...withAxis(10, 80, 9000), axisImageDeg: null })).toBe(false);
    expect(hasAxis({ ...withAxis(10, 80, 9000), axisViewDeg: null })).toBe(false);
    expect(hasAxis({ ...withAxis(10, 80, 9000), focalPx: null })).toBe(false);
    expect(hasAxis({ ...withAxis(10, 80, 9000), axisImageDeg: NaN })).toBe(false);
    expect(hasAxis({ ...withAxis(10, 80, 9000), focalPx: Infinity })).toBe(false);
  });
  test("falso fuera de rango", () => {
    expect(hasAxis(withAxis(10, 180, 9000))).toBe(false);
    expect(hasAxis(withAxis(10, 0, 9000))).toBe(false);
    expect(hasAxis(withAxis(-180, 80, 9000))).toBe(false);
    expect(hasAxis(withAxis(10, 80, 0))).toBe(false);
  });
});

describe("compatibilidad con radiusAtRow", () => {
  const rows = [0, 1500, 3000, 4200, 6000];
  for (const tipAtTop of [true, false]) {
    test(`sin eje, tipAtTop=${tipAtTop}`, () => {
      const g = { ...base, tipAtTop };
      if (!tipAtTop) {
        const c = { rc_m: 10, gsd_mm_px: 1, width_px: 100, height_px: 3956, axisImageDeg: null, axisViewDeg: null, focalPx: null, tipAtTop: false };
        expect(radiusAtPoint({ x: 0, y: 223 }, c)).toBe(radiusAtRow(223, { rc_m: 10, gsd_mm_px: 1, height_px: 3956, tipAtTop: false }));
      }
      for (const y of rows) {
        const exp = radiusAtRow(y, { rc_m: 30, gsd_mm_px: 1.1, height_px: H, tipAtTop });
        expect(radiusAtPoint({ x: 1234, y }, g)!).toBe(exp);
      }
    });
  }
  test("α=0, φ=90: coincide con la fórmula de punta arriba", () => {
    const g = withAxis(0, 90, 7777, 1.1);
    for (const y of rows) {
      const exp = radiusAtRow(y, { rc_m: 30, gsd_mm_px: 1.1, height_px: H, tipAtTop: true });
      expect(radiusAtPoint({ x: 10, y }, g)!).toBeCloseTo(exp, 9);
    }
  });
});

describe("casos sin medida", () => {
  test("GSD nulo o no positivo", () => {
    expect(bladePoint({ x: 1, y: 1 }, { ...base, gsd_mm_px: null })).toBeNull();
    expect(bladePoint({ x: 1, y: 1 }, { ...base, gsd_mm_px: 0 })).toBeNull();
    expect(radiusAtPoint({ x: 1, y: 1 }, { ...base, gsd_mm_px: null })).toBeNull();
  });
  test("rc_m nulo", () => {
    expect(radiusAtPoint({ x: 1, y: 1 }, { ...base, rc_m: null })).toBeNull();
  });
  test("rayo casi paralelo al plano (φ=10)", () => {
    const g = { ...withAxis(0, 10, 1000), gsd_mm_px: 1 };
    const at = (y: number) => bladePoint({ x: W / 2, y: H / 2 + y }, g);
    expect(at(-1000 * Math.tan((10 * Math.PI) / 180))).toBeNull();
    expect(at(-170)).toBeNull();
    const c = at(0);
    expect(c).not.toBeNull();
    expect(Number.isFinite(c!.long_mm)).toBe(true);
  });
});

describe("bladePlane", () => {
  test("signo opuesto a cada lado del eje", () => {
    const g = withAxis(20, 70, 9000);
    const a = bladePlane({ x: W / 2 + 300, y: H / 2 }, g)!;
    const b = bladePlane({ x: W / 2 - 300, y: H / 2 }, g)!;
    expect(Math.sign(a.trans_signed_mm)).toBe(-Math.sign(b.trans_signed_mm));
    expect(a.trans_signed_mm).not.toBe(0);
  });
  test("sin eje, trans = x·g", () => {
    const r = bladePlane({ x: W / 2 - 10, y: H / 2 }, base)!;
    expect(r.trans_signed_mm).toBeCloseTo(-11, 9);
  });
});

describe("axisDirection", () => {
  test("α=90 apunta a la derecha", () => {
    const d = axisDirection(withAxis(90, 90, 1000));
    expect(d.x).toBeCloseTo(1, 9);
    expect(d.y).toBeCloseTo(0, 9);
  });
  test("sin eje depende de tipAtTop", () => {
    expect(axisDirection(base)).toEqual({ x: 0, y: -1 });
    expect(axisDirection({ ...base, tipAtTop: false })).toEqual({ x: 0, y: 1 });
  });
});
