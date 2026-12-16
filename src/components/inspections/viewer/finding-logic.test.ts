import { describe, expect, it } from "vitest";
import type { BladeGeometry, Pt, Region } from "@/lib/blade";
import {
  alignedBox,
  bladeY,
  boxAxisFor,
  canDeleteComment,
  canEditComment,
  closestByFace,
  dragVertex,
  fmtArea,
  fmtMm,
  fmtRadius,
  handleDragMoved,
  handlesEnabled,
  hitFinding,
  historyLines,
  modelLength,
  moveVertex,
  nearestHandle,
  pointInPolygon,
  regionOutline,
  regionPoints,
  toRegion,
} from "./finding-logic";
import { pickHistoryFields } from "@/lib/inspections/history";

const size = { w: 1000, h: 500 };

describe("regiones", () => {
  it("el recuadro guarda 2 esquinas ordenadas [mín, máx] y normalizadas", () => {
    const r = toRegion("box", [{ x: 800, y: 400 }, { x: 200, y: 100 }], size);
    expect(r).toEqual({ type: "box", points: [[0.2, 0.2], [0.8, 0.8]] });
  });

  it("limita los puntos a la foto (0–1)", () => {
    const r = toRegion("polygon", [{ x: -50, y: 10 }, { x: 1200, y: 600 }, { x: 500, y: 250 }], size);
    expect(r.points).toEqual([[0, 0.02], [1, 1], [0.5, 0.5]]);
  });

  it("el contorno de un recuadro son sus 4 esquinas en px", () => {
    const box: Region = { type: "box", points: [[0.1, 0.2], [0.3, 0.4]] };
    expect(regionPoints(box, size)).toHaveLength(2);
    expect(regionOutline(box, size)).toEqual([
      { x: 100, y: 100 },
      { x: 300, y: 100 },
      { x: 300, y: 200 },
      { x: 100, y: 200 },
    ]);
  });

  it("mover una esquina del recuadro vuelve a ordenar y conserva 2 puntos", () => {
    const box: Region = { type: "box", points: [[0.1, 0.2], [0.3, 0.4]] };
    // La esquina mínima pasa más allá de la máxima: el recuadro se reordena.
    const moved = moveVertex(box, 0, { x: 500, y: 300 }, size);
    expect(moved).toEqual({ type: "box", points: [[0.3, 0.4], [0.5, 0.6]] });
  });

  it("cruzar esquinas del recuadro: cada arrastre parte de la región inicial", () => {
    const sq = { w: 1000, h: 1000 };
    const start: Region = { type: "box", points: [[0.01, 0.01], [0.1, 0.1]] }; // lo (10,10) · hi (100,100)
    const first = moveVertex(start, 0, { x: 150, y: 50 }, sq);
    expect(first).toEqual({ type: "box", points: [[0.1, 0.05], [0.15, 0.1]] });
    // Siguiente paso del mismo arrastre: desde `start`, no desde `first` (donde el índice 0 ya es otra esquina).
    const second = moveVertex(start, 0, { x: 160, y: 50 }, sq);
    expect(second.points[0][0] * 1000).toBeCloseTo(100);
    expect(second.points[1][0] * 1000).toBeCloseTo(160);
  });

  it("mover un vértice del polígono solo cambia ese vértice", () => {
    const poly: Region = { type: "polygon", points: [[0, 0], [0.5, 0], [0.5, 0.5]] };
    const moved = moveVertex(poly, 2, { x: 250, y: 400 }, size);
    expect(moved.points).toEqual([[0, 0], [0.5, 0], [0.25, 0.8]]);
    expect(moveVertex(poly, 7, { x: 1, y: 1 }, size)).toBe(poly);
  });
});

describe("recuadro alineado con la pala", () => {
  const S = Math.SQRT1_2;
  const sub = (a: Pt, b: Pt) => ({ x: a.x - b.x, y: a.y - b.y });
  const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y;
  /** Producto escalar de cada par de lados contiguos (px), en valor absoluto. */
  const cornerDots = (q: Pt[]) => q.map((p, i) => Math.abs(dot(sub(q[(i + 1) % 4]!, p), sub(q[(i + 3) % 4]!, p))));
  const axis30 = { x: Math.sin(Math.PI / 6), y: -Math.cos(Math.PI / 6) };

  it("con el eje horizontal es el recuadro de siempre, empezando por p1", () => {
    expect(alignedBox({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 1, y: 0 })).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ]);
  });

  it("con el eje a 45°: lados a 45° y diagonal de p1 a p2", () => {
    const q = alignedBox({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: S, y: S });
    expect(q[0]).toEqual({ x: 0, y: 0 });
    expect(q[2]).toEqual({ x: 10, y: 0 });
    expect(q[1].x).toBeCloseTo(5, 12);
    expect(q[1].y).toBeCloseTo(5, 12);
    expect(q[3].x).toBeCloseTo(5, 12);
    expect(q[3].y).toBeCloseTo(-5, 12);
    for (let i = 0; i < 4; i++) {
      const side = sub(q[(i + 1) % 4]!, q[i]!);
      expect(Math.abs(side.x)).toBeCloseTo(Math.abs(side.y), 12); // 45° con los ejes de la foto
    }
    expect(Math.max(...cornerDots(q))).toBeLessThan(1e-6);
  });

  it("el eje no necesita ser unitario", () => {
    expect(alignedBox({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 3, y: 0 })).toEqual(alignedBox({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 1, y: 0 }));
  });

  it("toRegion con eje: polígono alineado de 4 puntos normalizados; rectángulo en px aunque la foto no sea cuadrada", () => {
    const r = toRegion("box", [{ x: 400, y: 200 }, { x: 600, y: 300 }], size, { axis: axis30 });
    expect(r).not.toBeNull();
    if (!r || r.type !== "polygon") throw new Error("se esperaba un polígono");
    expect(r.aligned).toBe(true);
    expect(r.points).toHaveLength(4);
    for (const [x, y] of r.points) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
    }
    expect(r.points[0]).toEqual([0.4, 0.4]);
    expect(r.points[2]).toEqual([0.6, 0.6]);
    const q = regionPoints(r, size);
    expect(Math.max(...cornerDots(q))).toBeLessThan(1e-6);
    // Un lado sigue el eje de la pala.
    const side = sub(q[1]!, q[0]!);
    expect(Math.abs(side.x * axis30.y - side.y * axis30.x)).toBeLessThan(1e-6);
    // El contorno es el polígono mismo.
    expect(regionOutline(r, size)).toEqual(q);
  });

  it("toRegion sin eje: el recuadro de siempre", () => {
    const pts = [{ x: 800, y: 400 }, { x: 200, y: 100 }];
    expect(toRegion("box", pts, size, {})).toEqual({ type: "box", points: [[0.2, 0.2], [0.8, 0.8]] });
    expect(toRegion("box", pts, size, { axis: undefined })).toEqual(toRegion("box", pts, size));
  });

  it("toRegion con eje: si una esquina sale de la foto no hay región", () => {
    // Esquinas casi en los bordes: girado 30°, el rectángulo no cabe.
    expect(toRegion("box", [{ x: 5, y: 5 }, { x: 995, y: 495 }], size, { axis: axis30 })).toBeNull();
  });

  const aligned = toRegion("box", [{ x: 400, y: 200 }, { x: 600, y: 300 }], size, { axis: axis30 })!;

  it("arrastrar un vértice conserva los 4 ángulos rectos, la orientación y la esquina opuesta", () => {
    const before = regionPoints(aligned, size);
    for (let i = 0; i < 4; i++) {
      const v = before[i]!;
      const r = dragVertex(aligned, i, { x: v.x + 3, y: v.y + 2 }, { x: v.x + 18, y: v.y - 5 }, size);
      if (r.type !== "polygon") throw new Error("se esperaba un polígono");
      expect(r.aligned).toBe(true);
      expect(r.points).toHaveLength(4);
      // La esquina opuesta no se mueve (idéntica).
      expect(r.points[(i + 2) % 4]).toEqual(aligned.points[(i + 2) % 4]);
      const q = regionPoints(r, size);
      // El vértice tomado sigue al puntero (+15, −7) y conserva su índice.
      expect(q[i]!.x).toBeCloseTo(v.x + 15, 9);
      expect(q[i]!.y).toBeCloseTo(v.y - 7, 9);
      expect(Math.max(...cornerDots(q))).toBeLessThan(1e-6);
      const side = sub(q[1]!, q[0]!);
      const c = Math.abs(side.x * axis30.y - side.y * axis30.x);
      const d = Math.abs(dot(side, axis30));
      expect(Math.min(c, d)).toBeLessThan(1e-6); // sigue paralelo o perpendicular al eje
    }
  });

  it("moveVertex en un recuadro alineado: sigue alineado sin pedir el eje (lo toma de la región)", () => {
    const r = moveVertex(aligned, 2, { x: 650, y: 330 }, size);
    if (r.type !== "polygon") throw new Error("se esperaba un polígono");
    expect(r.aligned).toBe(true);
    expect(Math.max(...cornerDots(regionPoints(r, size)))).toBeLessThan(1e-6);
    expect(moveVertex(aligned, 4, { x: 1, y: 1 }, size)).toBe(aligned);
  });

  it("arrastre que saca una esquina de la foto: se rechaza y la región queda igual", () => {
    const v = regionPoints(aligned, size)[2]!;
    expect(dragVertex(aligned, 2, v, { x: 990, y: 495 }, size)).toBe(aligned);
    expect(dragVertex(aligned, 0, regionPoints(aligned, size)[0]!, { x: -20, y: 200 }, size)).toBe(aligned);
  });

  it("arrastre sin desplazamiento: la misma región", () => {
    const v = regionPoints(aligned, size)[1]!;
    expect(dragVertex(aligned, 1, v, v, size)).toBe(aligned);
  });

  it("un polígono de 4 puntos sin `aligned` se edita como polígono libre", () => {
    const poly: Region = { type: "polygon", points: [[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6]] };
    const r = moveVertex(poly, 0, { x: 300, y: 150 }, size);
    expect(r).toEqual({ type: "polygon", points: [[0.3, 0.3], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6]] });
  });

  describe("eje para recuadros nuevos", () => {
    const g = (axisImageDeg: number | null, extra: Partial<BladeGeometry> = {}): BladeGeometry => ({
      rc_m: 30,
      gsd_mm_px: 1,
      width_px: 1000,
      height_px: 500,
      axisImageDeg,
      axisViewDeg: axisImageDeg == null ? null : 80,
      focalPx: axisImageDeg == null ? null : 3000,
      tipAtTop: true,
      ...extra,
    });

    it("Standard (sin eje) o |α| ≤ 1°: sin eje, recuadro recto", () => {
      expect(boxAxisFor(g(null))).toBeNull();
      expect(boxAxisFor(g(0))).toBeNull();
      expect(boxAxisFor(g(1))).toBeNull();
      expect(boxAxisFor(g(-0.5))).toBeNull();
      expect(boxAxisFor(g(30, { focalPx: null }))).toBeNull(); // datos incompletos = sin eje
    });

    it("|α| > 1°: la dirección raíz → punta en la foto", () => {
      const a = boxAxisFor(g(30))!;
      expect(a.x).toBeCloseTo(0.5, 12);
      expect(a.y).toBeCloseTo(-Math.sqrt(3) / 2, 12);
      expect(boxAxisFor(g(-1.5))).not.toBeNull();
    });
  });
});

describe("asas y selección", () => {
  it("elige el asa más cercana dentro del radio", () => {
    const handles = [{ x: 10, y: 10 }, { x: 18, y: 10 }];
    expect(nearestHandle(handles, { x: 16, y: 11 })).toBe(1);
    expect(nearestHandle(handles, { x: 100, y: 100 })).toBeNull();
  });

  it("apoyar sin moverse (≤ 4 px) no es arrastre: no se guarda", () => {
    expect(handleDragMoved({ x: 100, y: 100 }, { x: 100, y: 100 })).toBe(false);
    expect(handleDragMoved({ x: 100, y: 100 }, { x: 103, y: 102 })).toBe(false);
    expect(handleDragMoved({ x: 100, y: 100 }, { x: 105, y: 100 })).toBe(true);
  });

  it("el vértice se desplaza lo mismo que el puntero, sin saltar al cursor", () => {
    const sz = { w: 1000, h: 500 };
    const poly: Region = { type: "polygon", points: [[0.1, 0.1], [0.5, 0.1], [0.3, 0.5]] };
    // Apoyo a 8 px del vértice 0 (100, 50) y arrastro 20 px a la derecha y 10 abajo.
    const r = dragVertex(poly, 0, { x: 108, y: 55 }, { x: 128, y: 65 }, sz);
    expect(r.points[0]).toEqual([0.12, 0.12]);
    expect(r.points.slice(1)).toEqual(poly.points.slice(1));
    // Sin desplazamiento la región queda igual aunque el apoyo no esté sobre el vértice.
    expect(dragVertex(poly, 0, { x: 108, y: 55 }, { x: 108, y: 55 }, sz)).toEqual(poly);
    expect(dragVertex(poly, 9, { x: 0, y: 0 }, { x: 5, y: 5 }, sz)).toBe(poly);
  });

  it("sin asas con una herramienta térmica activa, sin permiso o fuera de «Mover»", () => {
    const base = { canEdit: true, hasSelection: true, tool: "move", thermalToolActive: false };
    expect(handlesEnabled(base)).toBe(true);
    expect(handlesEnabled({ ...base, thermalToolActive: true })).toBe(false);
    expect(handlesEnabled({ ...base, canEdit: false })).toBe(false);
    expect(handlesEnabled({ ...base, tool: "area" })).toBe(false);
    expect(handlesEnabled({ ...base, hasSelection: false })).toBe(false);
  });

  it("punto en polígono", () => {
    const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    expect(pointInPolygon({ x: 5, y: 5 }, sq)).toBe(true);
    expect(pointInPolygon({ x: 15, y: 5 }, sq)).toBe(false);
  });

  it("con daños superpuestos gana el de menor área", () => {
    const big: Region = { type: "box", points: [[0, 0], [1, 1]] };
    const small: Region = { type: "polygon", points: [[0.4, 0.4], [0.6, 0.4], [0.5, 0.6]] };
    const list = [
      { id: "big", region: big },
      { id: "small", region: small },
      { id: "none", region: null },
    ];
    expect(hitFinding(list, { x: 500, y: 230 }, size)).toBe("small");
    expect(hitFinding(list, { x: 50, y: 50 }, size)).toBe("big");
    expect(hitFinding([], { x: 50, y: 50 }, size)).toBeNull();
  });
});

describe("otras caras", () => {
  const p = (id: string, face: string | null, r: number | null, blade = "A") => ({ id, blade, face, radius_center_m: r });
  const photos = [p("te1", "TE", 30), p("le1", "LE", 10), p("le2", "LE", 29), p("le3", "LE", 31.5), p("ps1", "PS", 40), p("ss0", "SS", null), p("ssB", "SS", 30, "B")];

  it("por cada otra cara toma la foto de radio más cercano en la misma pala", () => {
    const out = closestByFace(photos, p("te1", "TE", 30));
    expect(out.map((o) => [o.face, o.photo.id])).toEqual([
      ["LE", "le2"],
      ["PS", "ps1"],
    ]);
  });

  it("sin radio en la foto actual no compara", () => {
    expect(closestByFace(photos, p("x", "TE", null))).toEqual([]);
  });
});

describe("modelo 2D", () => {
  it("y(r) = y_root − (r/L)·(y_root − y_tip)", () => {
    expect(bladeY(0, 50, 600, 20)).toBe(600);
    expect(bladeY(50, 50, 600, 20)).toBe(20);
    expect(bladeY(25, 50, 600, 20)).toBe(310);
    expect(bladeY(80, 50, 600, 20)).toBe(20); // limitado a la punta
    expect(bladeY(10, 0, 600, 20)).toBe(600);
  });

  it("largo: el de la inspección o el mayor radio conocido", () => {
    expect(modelLength(56.5, [10, 60])).toBe(56.5);
    expect(modelLength(null, [10, null, 42])).toBe(42);
    expect(modelLength(null, [null])).toBeNull();
  });
});

describe("formatos", () => {
  it("mm con separador de miles y radio en m", () => {
    expect(fmtMm(1535.4)).toBe("1 535 mm");
    expect(fmtArea(1570549)).toBe("1 570 549 mm²");
    expect(fmtRadius(37.256)).toBe("37.26 m");
    expect(fmtMm(null)).toBe("—");
  });
});

describe("comentarios", () => {
  const me = { id: "u1", isAdmin: false };
  it("el autor edita y borra el suyo; otro no", () => {
    expect(canEditComment({ author_id: "u1" }, me, true)).toBe(true);
    expect(canDeleteComment({ author_id: "u1" }, me, true)).toBe(true);
    expect(canEditComment({ author_id: "u2" }, me, true)).toBe(false);
    expect(canDeleteComment({ author_id: "u2" }, me, true)).toBe(false);
    expect(canEditComment({ author_id: "u1" }, me, false)).toBe(false);
  });
  it("el admin borra cualquiera pero solo edita los suyos", () => {
    const admin = { id: "a", isAdmin: true };
    expect(canDeleteComment({ author_id: "u2" }, admin, true)).toBe(true);
    expect(canEditComment({ author_id: "u2" }, admin, true)).toBe(false);
  });
});

describe("historial", () => {
  const types = { t1: "Erosión", t2: "Grieta" };
  it("alta", () => {
    expect(historyLines("insert", null, { type_id: "t1", severity: 3, status: "confirmed" }, types)).toEqual([
      "Creado: Erosión · Cat 3 · Confirmado",
    ]);
  });
  it("cambio de severidad y medidas", () => {
    const lines = historyLines("update", { severity: 2, width_mm: 100 }, { severity: 4, width_mm: 120.4 }, types);
    expect(lines).toEqual(["Severidad: Cat 2 → Cat 4", "Transversal: 100 mm → 120 mm"]);
  });
  it("radio inicio y fin con unidad y dos decimales, como el radio", () => {
    const lines = historyLines("update", { radius_m: 12.5, radius_start_m: null, radius_end_m: 13 },
      { radius_m: 12.456, radius_start_m: 12.3456, radius_end_m: 14.1 }, types);
    expect(lines).toEqual(["Radio: 12.50 m → 12.46 m", "Radio inicio: — → 12.35 m", "Radio fin: 13.00 m → 14.10 m"]);
  });
  it("región y tipo", () => {
    expect(historyLines("update", { type_id: "t1", region: true }, { type_id: "t2", region: true }, types)).toEqual([
      "Tipo: Erosión → Grieta",
      "Región: vértices movidos",
    ]);
  });
  it("solo viajan los campos del historial", () => {
    expect(pickHistoryFields({ severity: 2, corrected_by: "x", region: { type: "box" }, ai_original: {} })).toEqual({ severity: 2, region: true });
    expect(pickHistoryFields(null)).toBeNull();
    expect(pickHistoryFields([1])).toBeNull();
  });
});
