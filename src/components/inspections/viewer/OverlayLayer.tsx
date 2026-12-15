"use client";

import type { ReactNode, SyntheticEvent } from "react";
import { imageToScreen, rectangleFrom3Points, type AxisRulerTick, type Pt, type ViewState } from "@/lib/blade";
import type { MeasureDraft } from "./useAreaTool";
import { groupInt, type AreaMeasurement, type DistanceMeasurement } from "./viewer-logic";

/** Transformación SVG equivalente a la CSS de la imagen: dentro del grupo se dibuja en px del original. */
export function imageGroupTransform(v: ViewState): string {
  return `translate(${v.containerW / 2 + v.panX} ${v.containerH / 2 + v.panY}) rotate(${v.rotationDeg}) scale(${v.zoom}) translate(${-v.imageW / 2} ${-v.imageH / 2})`;
}

const LABEL_BG = "rgba(0,0,0,0.72)";

const MEASURE_STROKE = "#38BDF8";
const DISTANCE_STROKE = "#A3E635";
const LABEL_W = 196;
const DISTANCE_LABEL_W = 176;

const KIND_LABEL = { longitudinal: "Longitudinal", transversal: "Transversal", diagonal: "Diagonal" } as const;
const LABEL_LINE = 15;

// El botón ✕ no debe iniciar gestos del escenario (ni añadir puntos).
const stop = (e: SyntheticEvent) => e.stopPropagation();

const ptsAttr = (pts: Pt[]) => pts.map((p) => `${p.x},${p.y}`).join(" ");

type Label = { id: number; at: Pt; lines: string[]; w: number; kind: "area" | "distance" };

/** Etiqueta de una medición de área, en px de pantalla, encima de la esquina más alta del rectángulo. */
function areaLabel(m: AreaMeasurement, view: ViewState): Label {
  const s = m.corners.map((p) => imageToScreen(p, view));
  const at = { x: s.reduce((a, p) => a + p.x, 0) / s.length, y: Math.min(...s.map((p) => p.y)) - 8 };
  const r = m.readout;
  const lines = r
    ? [`Longitudinal ${groupInt(r.longitudinal_mm)} mm`, `Transversal ${groupInt(r.transversal_mm)} mm`, `Área ${groupInt(r.area_mm2)} mm²`]
    : [m.missing ?? "Sin escala"];
  return { id: m.id, at, lines, w: LABEL_W, kind: "area" };
}

/** Etiqueta de una distancia, en px de pantalla, encima del punto medio del segmento. */
function distanceLabel(d: DistanceMeasurement, view: ViewState): Label {
  const a = imageToScreen(d.a, view);
  const b = imageToScreen(d.b, view);
  const at = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 10 };
  const r = d.readout;
  return { id: d.id, at, lines: [r ? `${KIND_LABEL[r.kind]} ${groupInt(r.distance_mm)} mm` : (d.missing ?? "Sin escala")], w: DISTANCE_LABEL_W, kind: "distance" };
}

const AXIS_RULER = "#FDE047";
const AXIS_RULER_HALO = "rgba(0,0,0,0.75)";

/**
 * Regla sobre el eje de la pala (foto inclinada), en px de pantalla: el lomo une la primera y la última
 * marca, cada marca es perpendicular al eje y su etiqueta (radio en mm) va por fuera del extremo `b`.
 */
function AxisRuler({ ticks }: { ticks: AxisRulerTick[] }) {
  if (ticks.length === 0) return null;
  const mid = (t: AxisRulerTick): Pt => ({ x: (t.a.x + t.b.x) / 2, y: (t.a.y + t.b.y) / 2 });
  const first = mid(ticks[0]!);
  const last = mid(ticks[ticks.length - 1]!);
  return (
    <g data-testid="axis-ruler" aria-label="Regla en milímetros desde la raíz, sobre el eje de la pala">
      <line x1={first.x} y1={first.y} x2={last.x} y2={last.y} stroke={AXIS_RULER_HALO} strokeWidth={3.5} />
      <line x1={first.x} y1={first.y} x2={last.x} y2={last.y} stroke={AXIS_RULER} strokeWidth={1.5} />
      {ticks.map((t, i) => {
        const len = Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y) || 1;
        const n = { x: (t.b.x - t.a.x) / len, y: (t.b.y - t.a.y) / len };
        const anchor = n.x > 0.35 ? "start" : n.x < -0.35 ? "end" : "middle";
        const dy = anchor !== "middle" ? "0.32em" : n.y > 0 ? "0.9em" : "-0.25em";
        return (
          <g key={t.r_m} data-testid="axis-ruler-tick">
            <line x1={t.a.x} y1={t.a.y} x2={t.b.x} y2={t.b.y} stroke={AXIS_RULER_HALO} strokeWidth={3.5} />
            <line x1={t.a.x} y1={t.a.y} x2={t.b.x} y2={t.b.y} stroke={AXIS_RULER} strokeWidth={1.5} />
            <text
              x={t.b.x + n.x * 4}
              y={t.b.y + n.y * 4}
              dy={dy}
              textAnchor={anchor}
              fill={AXIS_RULER}
              stroke={AXIS_RULER_HALO}
              strokeWidth={3}
              paintOrder="stroke"
              fontSize={10}
              fontFamily="ui-monospace, monospace"
            >
              {groupInt(Number(t.label))}
              {i === ticks.length - 1 ? " mm" : ""}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/**
 * Capa SVG sobre la foto. Las formas van en coordenadas de imagen (grupo transformado, trazo que no
 * escala); los textos van en coordenadas de pantalla para que no giren ni cambien de tamaño.
 */
export function OverlayLayer({
  view,
  crosshair,
  measureDraft = null,
  measurements = [],
  distances = [],
  onRemoveMeasurement,
  shapes,
  axisRuler = null,
}: {
  view: ViewState;
  /** Formas de daños, dibujadas en px del original (dentro del grupo transformado). */
  shapes?: ReactNode;
  /** Cursor en px del contenedor y texto (radio o coordenadas). */
  crosshair: { screen: Pt; text: string } | null;
  /** Medición en curso (área: 1 o 2 puntos; distancia: 1 punto; y el cursor). */
  measureDraft?: MeasureDraft | null;
  /** Mediciones de área terminadas (temporales). */
  measurements?: AreaMeasurement[];
  /** Distancias terminadas (temporales). */
  distances?: DistanceMeasurement[];
  onRemoveMeasurement?: (id: number) => void;
  /** Marcas de la regla sobre el eje de la pala (px de pantalla); null si no se dibuja. */
  axisRuler?: AxisRulerTick[] | null;
}) {
  const vertexR = 4 / view.zoom;
  const dPts = measureDraft?.points ?? [];
  const cur = measureDraft?.cursor ?? null;
  let preview: Pt[] | null = null;
  const isDistance = measureDraft?.mode === "distance";
  const stroke = isDistance ? DISTANCE_STROKE : MEASURE_STROKE;
  if (dPts.length === 1 && cur) preview = [dPts[0]!, cur];
  else if (dPts.length === 2 && cur) preview = rectangleFrom3Points(dPts[0]!, dPts[1]!, cur);
  const removable = onRemoveMeasurement != null;
  const labels = [...measurements.map((m) => areaLabel(m, view)), ...distances.map((d) => distanceLabel(d, view))];

  return (
    <>
    <svg className="pointer-events-none absolute inset-0 z-[5]" width={view.containerW} height={view.containerH} data-testid="overlay">
      <g transform={imageGroupTransform(view)}>
        {shapes}
        {measurements.map((m) => (
          <polygon
            key={m.id}
            points={ptsAttr(m.corners)}
            fill="rgba(56,189,248,0.18)"
            stroke={MEASURE_STROKE}
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
            data-testid="area-polygon"
          />
        ))}
        {distances.map((d) => (
          <line
            key={d.id}
            x1={d.a.x}
            y1={d.a.y}
            x2={d.b.x}
            y2={d.b.y}
            stroke={DISTANCE_STROKE}
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
            data-testid="distance-line"
          />
        ))}
        {distances.flatMap((d) => [d.a, d.b].map((p, i) => <circle key={`${d.id}-${i}`} cx={p.x} cy={p.y} r={vertexR} fill={DISTANCE_STROKE} stroke="#1A2E05" strokeWidth={1} vectorEffect="non-scaling-stroke" />))}
        {preview && (
          <polygon
            points={ptsAttr(preview)}
            fill={isDistance ? "none" : "rgba(56,189,248,0.08)"}
            stroke={stroke}
            strokeWidth={1.5}
            strokeDasharray="6 4"
            vectorEffect="non-scaling-stroke"
            data-testid={isDistance ? "distance-preview" : "area-preview"}
          />
        )}
        {dPts.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r={vertexR} fill={stroke} stroke="#0C4A6E" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ))}
      </g>

      {axisRuler && <AxisRuler ticks={axisRuler} />}

      {labels.map((l) => {
        const h = l.lines.length * LABEL_LINE + 6;
        return (
          <g key={l.id} transform={`translate(${l.at.x} ${l.at.y})`} data-testid={`${l.kind}-readout`}>
            <rect x={-l.w / 2} y={-h} width={l.w} height={h} rx={2} fill={LABEL_BG} />
            {l.lines.map((t, i) => (
              <text key={i} x={-l.w / 2 + 8} y={-h + 15 + i * LABEL_LINE} fill={l.kind === "distance" ? "#ECFCCB" : "#E0F2FE"} fontSize={12} fontFamily="ui-monospace, monospace">
                {t}
              </text>
            ))}
          </g>
        );
      })}

      {crosshair && (
        <g data-testid="crosshair">
          <line x1={0} x2={view.containerW} y1={crosshair.screen.y} y2={crosshair.screen.y} stroke="#F43F5E" strokeWidth={1} strokeDasharray="4 3" />
          <line x1={crosshair.screen.x} x2={crosshair.screen.x} y1={0} y2={view.containerH} stroke="#F43F5E" strokeWidth={1} strokeDasharray="4 3" />
          <rect x={crosshair.screen.x + 10} y={crosshair.screen.y - 26} width={crosshair.text.length * 7.4 + 12} height={20} rx={2} fill={LABEL_BG} />
          <text x={crosshair.screen.x + 16} y={crosshair.screen.y - 12} fill="#FECDD3" fontSize={12} fontFamily="ui-monospace, monospace" data-testid="crosshair-text">
            {crosshair.text}
          </text>
        </g>
      )}
    </svg>
    {removable && labels.map((l) => {
      const h = l.lines.length * LABEL_LINE + 6;
      return (
        <button
          key={l.id}
          type="button"
          aria-label="Borrar esta medición"
          title="Borrar esta medición"
          onPointerDown={stop}
          onDoubleClick={stop}
          onClick={() => onRemoveMeasurement(l.id)}
          className="absolute z-[6] flex h-5 w-5 items-center justify-center rounded-[2px] text-xs text-sky-100 hover:bg-white/20"
          style={{ left: l.at.x + l.w / 2 - 22, top: l.at.y - h + 2 }}
          data-testid={`${l.kind}-remove`}
        >
          ✕
        </button>
      );
    })}
    </>
  );
}
