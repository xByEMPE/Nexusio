import { describe, expect, it } from "vitest";
import { axisDirection, radiusAtPoint, type BladeGeometry } from "./frame";
import { rowAtRadius } from "./radius";
import { imageToScreen, screenToImage } from "./transform";
import { axisRulerTicks, horizontalRulerTicks, rulerStep, rulerTicks } from "./ruler";

const f = { rc_m: 10, gsd_mm_px: 1, height_px: 3000, tipAtTop: true };
const v = { zoom: 1, panX: 0, panY: 0, rotationDeg: 0, containerW: 800, containerH: 600, imageW: 5280, imageH: 3000 };

describe("rulerStep", () => {
  it("elige 1·2·5·10 × 10ⁿ", () => {
    expect(rulerStep(1, 1)).toBeCloseTo(0.1); // t = 0.08
    expect(rulerStep(1, 2)).toBeCloseTo(0.2); // t = 0.16
    expect(rulerStep(1, 5)).toBeCloseTo(0.5); // t = 0.4
    expect(rulerStep(1, 10)).toBeCloseTo(1); // t = 0.8
    expect(rulerStep(0.5, 1)).toBeCloseTo(0.2); // t = 0.16
  });
  it("devuelve NaN con zoom o GSD no positivos", () => {
    expect(rulerStep(0, 1)).toBeNaN();
    expect(rulerStep(-1, 1)).toBeNaN();
    expect(rulerStep(1, 0)).toBeNaN();
    expect(rulerStep(1, -2)).toBeNaN();
  });
});

describe("rulerTicks", () => {
  it("devuelve [] si la vista está rotada", () => {
    expect(rulerTicks({ ...v, rotationDeg: 90 }, f)).toEqual([]);
    expect(rulerTicks({ ...v, rotationDeg: -90 }, f)).toEqual([]);
    expect(rulerTicks({ ...v, rotationDeg: 180 }, f)).toEqual([]);
  });
  it("con rotación múltiplo de 360 sí hay marcas", () => {
    expect(rulerTicks({ ...v, rotationDeg: 360 }, f).length).toBeGreaterThan(0);
    expect(rulerTicks({ ...v, rotationDeg: -360 }, f).length).toBeGreaterThan(0);
  });
  it("marcas en múltiplos del paso, dentro de [-50, H+50], con etiqueta en mm", () => {
    const ticks = rulerTicks(v, f);
    const t10 = ticks.find((t) => t.label === "10000");
    expect(t10?.y).toBeCloseTo(300);
    expect(t10?.r_m).toBeCloseTo(10);
    for (const t of ticks) {
      expect(t.y).toBeGreaterThanOrEqual(-50);
      expect(t.y).toBeLessThanOrEqual(650);
      expect(t.label).toBe(String(Math.round(t.r_m * 1000)));
    }
    const up = ticks.find((t) => t.label === "10100");
    expect(up?.y).toBeCloseTo(200);
  });
  it("respeta pan y zoom", () => {
    const ticks = rulerTicks({ ...v, zoom: 2, panY: 40 }, f);
    const t = ticks.find((x) => x.label === "10000");
    expect(t?.y).toBeCloseTo(340);
  });
  it("usa las mismas fórmulas que el resto: y == imageToScreen(rowAtRadius(r)) con zoom y pan", () => {
    const w = { ...v, zoom: 1.7, panY: 42, panX: -20 };
    const ticks = rulerTicks(w, f);
    expect(ticks.length).toBeGreaterThan(0);
    for (const t of ticks) {
      const y = imageToScreen({ x: w.imageW / 2, y: rowAtRadius(t.r_m, f) }, w).y;
      expect(t.y).toBeCloseTo(y);
    }
  });
});

describe("horizontalRulerTicks", () => {
  // Foto 2000 px de ancho, GSD 1 mm/px, zoom 0.4 → 800 px de pantalla, centro en x = 400.
  const h = { zoom: 0.4, panX: 0, panY: 0, rotationDeg: 0, containerW: 800, containerH: 600, imageW: 2000, imageH: 3000 };

  it("0 en la columna central de la foto", () => {
    const ticks = horizontalRulerTicks(h, 1);
    const zero = ticks.find((t) => t.offset_mm === 0);
    expect(zero?.label).toBe("0");
    expect(zero?.x).toBeCloseTo(imageToScreen({ x: 1000, y: 0 }, h).x);
    expect(zero?.x).toBeCloseTo(400);
  });

  it("simétrica y con etiquetas positivas a los dos lados", () => {
    const ticks = horizontalRulerTicks(h, 1);
    const step = rulerStep(h.zoom, 1) * 1000; // 200 mm
    expect(step).toBeCloseTo(200);
    for (const t of ticks) {
      expect(Number(t.label)).toBeGreaterThanOrEqual(0);
      expect(t.label).toBe(String(Math.round(Math.abs(t.offset_mm))));
      const mirror = ticks.find((m) => m.offset_mm === -t.offset_mm);
      expect(mirror?.label).toBe(t.label);
      expect(mirror!.x - 400).toBeCloseTo(400 - t.x);
    }
    const left = ticks.find((t) => t.offset_mm === -200);
    const right = ticks.find((t) => t.offset_mm === 200);
    expect(left?.label).toBe("200");
    expect(right?.label).toBe("200");
    expect(left?.x).toBeCloseTo(320);
    expect(right?.x).toBeCloseTo(480);
  });

  it("respeta zoom y desplazamiento, y solo da marcas visibles", () => {
    const w = { ...h, zoom: 2, panX: 900 };
    const ticks = horizontalRulerTicks(w, 1);
    expect(ticks.length).toBeGreaterThan(0);
    for (const t of ticks) {
      expect(t.x).toBeGreaterThanOrEqual(-50);
      expect(t.x).toBeLessThanOrEqual(850);
      expect(t.x).toBeCloseTo(imageToScreen({ x: 1000 + t.offset_mm, y: 0 }, w).x);
    }
    // Centro de la foto en 400 + 900 = 1300: fuera de la pantalla, sin marca 0.
    expect(ticks.find((t) => t.offset_mm === 0)).toBeUndefined();
  });

  it("sin GSD o con giro no hay marcas", () => {
    expect(horizontalRulerTicks(h, 0)).toEqual([]);
    expect(horizontalRulerTicks({ ...h, rotationDeg: 90 }, 1)).toEqual([]);
    expect(horizontalRulerTicks({ ...h, rotationDeg: 360 }, 1).length).toBeGreaterThan(0);
  });
});

describe("axisRulerTicks", () => {
  // Foto 4000×3000, GSD 1 mm/px, cámara perpendicular (φ = 90°), pala horizontal con la punta a la derecha (α = 90°).
  const g: BladeGeometry = { rc_m: 20, gsd_mm_px: 1, width_px: 4000, height_px: 3000, axisImageDeg: 90, axisViewDeg: 90, focalPx: 4000, tipAtTop: true };
  const w = { zoom: 0.2, panX: 0, panY: 0, rotationDeg: 0, containerW: 800, containerH: 600, imageW: 4000, imageH: 3000 };

  it("con α = 90 las marcas son verticales y el radio crece hacia la derecha", () => {
    const ticks = axisRulerTicks(w, g);
    expect(ticks.length).toBeGreaterThan(2);
    for (const t of ticks) {
      expect(t.a.x).toBe(t.b.x);
      expect(t.label).toBe(String(Math.round(t.r_m * 1000)));
    }
    const sorted = [...ticks].sort((p, q) => p.a.x - q.a.x);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.r_m).toBeGreaterThan(sorted[i - 1]!.r_m);
  });

  it("marcas sobre la recta del eje que pasa por el centro, en múltiplos del paso de rulerStep", () => {
    const ticks = axisRulerTicks(w, g);
    const step = rulerStep(w.zoom, 1); // 0,5 m
    const c = imageToScreen({ x: 2000, y: 1500 }, w);
    const t20 = ticks.find((t) => t.label === "20000");
    expect((t20!.a.x + t20!.b.x) / 2).toBeCloseTo(c.x);
    expect((t20!.a.y + t20!.b.y) / 2).toBeCloseTo(c.y);
    for (const t of ticks) {
      expect(t.r_m / step).toBeCloseTo(Math.round(t.r_m / step));
      // radio del punto medio de la marca = su etiqueta
      const mid = screenToImage({ x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 }, w);
      expect(radiusAtPoint(mid, g)!).toBeCloseTo(t.r_m, 6);
    }
  });

  it("con la vista girada se calcula en la foto: el punto medio de cada marca sigue dando su radio", () => {
    const tilted: BladeGeometry = { ...g, axisImageDeg: 111, axisViewDeg: 70 };
    for (const rotationDeg of [90, 37]) {
      const r = { ...w, rotationDeg };
      const ticks = axisRulerTicks(r, tilted);
      expect(ticks.length).toBeGreaterThan(2);
      for (const t of ticks) {
        const mid = screenToImage({ x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 }, r);
        expect(radiusAtPoint(mid, tilted)!).toBeCloseTo(t.r_m, 6);
        // perpendicular al eje en pantalla
        const d = axisDirection(tilted);
        const phi = (rotationDeg * Math.PI) / 180;
        const sd = { x: d.x * Math.cos(phi) - d.y * Math.sin(phi), y: d.x * Math.sin(phi) + d.y * Math.cos(phi) };
        expect((t.b.x - t.a.x) * sd.x + (t.b.y - t.a.y) * sd.y).toBeCloseTo(0, 9);
      }
    }
    // α = 90 girada 90°: la pala queda vertical en pantalla y las marcas, horizontales.
    for (const t of axisRulerTicks({ ...w, rotationDeg: 90 }, g)) expect(t.a.y).toBe(t.b.y);
  });

  it("vacía sin radio o sin GSD", () => {
    expect(axisRulerTicks(w, { ...g, rc_m: null })).toEqual([]);
    expect(axisRulerTicks(w, { ...g, gsd_mm_px: null })).toEqual([]);
    expect(axisRulerTicks(w, { ...g, gsd_mm_px: 0 })).toEqual([]);
  });

  it("perspectiva fuerte (φ = 49°): sin NaN y con marcas separadas en pantalla", () => {
    const steep: BladeGeometry = { ...g, axisImageDeg: 30, axisViewDeg: 49, focalPx: 3000 };
    const ticks = axisRulerTicks(w, steep);
    expect(ticks.length).toBeGreaterThan(0);
    for (const t of ticks) for (const n of [t.a.x, t.a.y, t.b.x, t.b.y, t.r_m]) expect(Number.isFinite(n)).toBe(true);
    // Cerca del horizonte, con zoom, las marcas no se amontonan: al menos 24 px entre una y la siguiente.
    const near = { ...w, zoom: 3, panY: 1650 }; // el borde de arriba de la pantalla cae pasado el horizonte
    const close = axisRulerTicks(near, { ...steep, axisImageDeg: 0, axisViewDeg: 30, focalPx: 1500 });
    expect(close.length).toBeGreaterThan(1);
    for (let i = 1; i < close.length; i++) {
      const p = close[i - 1]!;
      const q = close[i]!;
      expect(q.r_m).toBeGreaterThan(p.r_m);
      expect(Math.hypot(q.a.x - p.a.x, q.a.y - p.a.y)).toBeGreaterThanOrEqual(24 - 1e-6);
    }
  });
});

describe("axisRulerTicks dentro de la foto", () => {
  it("con la vista alejada no hay marcas fuera de la foto", () => {
    const g: BladeGeometry = { rc_m: 20, gsd_mm_px: 1, width_px: 4000, height_px: 3000, axisImageDeg: 90, axisViewDeg: 90, focalPx: 4000, tipAtTop: true };
    const far = { zoom: 0.05, panX: 0, panY: 0, rotationDeg: 0, containerW: 800, containerH: 600, imageW: 4000, imageH: 3000 };
    const ticks = axisRulerTicks(far, g);
    expect(ticks.length).toBeGreaterThan(0);
    for (const t of ticks) {
      const mid = screenToImage({ x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 }, far);
      expect(mid.x).toBeGreaterThanOrEqual(-1e-6);
      expect(mid.x).toBeLessThanOrEqual(4000 + 1e-6);
    }
    // α = 111 girada 37°: los puntos medios quedan dentro del rectángulo de la foto.
    const tilted = { ...g, axisImageDeg: 111, axisViewDeg: 80 };
    const rot = { ...far, rotationDeg: 37 };
    for (const t of axisRulerTicks(rot, tilted)) {
      const mid = screenToImage({ x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 }, rot);
      expect(mid.x).toBeGreaterThanOrEqual(-1e-6);
      expect(mid.x).toBeLessThanOrEqual(4000 + 1e-6);
      expect(mid.y).toBeGreaterThanOrEqual(-1e-6);
      expect(mid.y).toBeLessThanOrEqual(3000 + 1e-6);
    }
  });

  it("cerca del horizonte el paso crece (step·2, ·5, ·10…) y las marcas caen en múltiplos redondos", () => {
    const g: BladeGeometry = { rc_m: 20, gsd_mm_px: 1, width_px: 4000, height_px: 3000, axisImageDeg: 0, axisViewDeg: 30, focalPx: 1500, tipAtTop: true };
    const near = { zoom: 3, panX: 0, panY: 1650, rotationDeg: 0, containerW: 800, containerH: 600, imageW: 4000, imageH: 3000 };
    const step = rulerStep(near.zoom, 1);
    const ticks = axisRulerTicks(near, g);
    expect(ticks.length).toBeGreaterThan(5);
    for (let i = 1; i < ticks.length; i++) {
      const pitch = ticks[i]!.r_m - ticks[i - 1]!.r_m;
      // la separación es un múltiplo de step y el radio, múltiplo de un paso 1·2·5 × step
      expect(pitch / step).toBeCloseTo(Math.round(pitch / step), 6);
      expect(ticks[i]!.r_m / step).toBeCloseTo(Math.round(ticks[i]!.r_m / step), 6);
    }
    // en la parte amontonada (arriba, hacia la punta) el paso es mayor que abajo
    const first = ticks[1]!.r_m - ticks[0]!.r_m;
    const last = ticks[ticks.length - 1]!.r_m - ticks[ticks.length - 2]!.r_m;
    expect(last).toBeGreaterThan(first);
  });
});
