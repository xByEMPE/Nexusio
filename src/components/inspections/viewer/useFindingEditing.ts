"use client";

import { useState } from "react";
import { imageToScreen, screenToImage, type Pt, type Region, type ViewState } from "@/lib/blade";
import type { ViewerFinding } from "./finding-data";
import { MIN_POLYGON_POINTS, alignedBox, dragVertex, handleDragMoved, handlesEnabled, nearestHandle, regionPoints, toRegion } from "./finding-logic";
import type { ShapeDraft } from "./FindingShapes";
import type { Tool } from "./Toolbar";
import { addVertex, type Size } from "./viewer-logic";

const DUP_PX = 4;
const MIN_BOX_PX = 6;
const ALIGNED_OUTSIDE = "El recuadro alineado con la pala sale de la foto: marca la esquina más adentro o usa «Recuadro recto».";

const regionKey = (r: Region | null) => JSON.stringify(r);

/**
 * Dibujo de un daño nuevo (recuadro con 2 clics; polígono con clics y «Cerrar») y edición de
 * vértices del daño elegido arrastrando sus asas. La región se guarda al soltar el asa, solo si hubo
 * arrastre (más de `HANDLE_DRAG_PX`); el vértice se desplaza lo mismo que el puntero. Con una herramienta
 * térmica activa no hay asas: sus clics nunca se convierten en ediciones de la región.
 * Con `boxAxis` el recuadro nuevo sigue el eje de la pala (polígono `aligned`); si no cabe en la foto,
 * el segundo clic se rechaza con un aviso.
 */
export function useFindingEditing({
  tool,
  view,
  image,
  selected,
  canEdit,
  thermalToolActive,
  boxAxis,
  onSaveRegion,
}: {
  tool: Tool;
  view: ViewState;
  image: Size;
  selected: ViewerFinding | null;
  canEdit: boolean;
  thermalToolActive: boolean;
  /** Eje (px) con el que alinear los recuadros nuevos; null = recuadro recto. */
  boxAxis: Pt | null;
  onSaveRegion: (id: string, region: Region) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<(ShapeDraft & { ready: boolean }) | null>(null);
  // `start`: región al empezar el arrastre. Cada movimiento parte de ella (no de la última), para que al
  // cruzar las esquinas de un recuadro (que se reordenan) el índice siga apuntando a la esquina tomada.
  // `from`: punto de apoyo (px de pantalla); `moved`: si ya pasó el umbral de arrastre.
  const [drag, setDrag] = useState<{ id: string; index: number; start: Region; region: Region; from: Pt; moved: boolean } | null>(null);
  const [saved, setSaved] = useState<{ id: string; region: Region; baseKey: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const drawType: Region["type"] | null = tool === "newBox" ? "box" : tool === "newPolygon" ? "polygon" : null;

  // Región mostrada del daño elegido: la del arrastre, la recién guardada (hasta que llegue del servidor) o la suya.
  const pendingSaved = saved && selected && saved.id === selected.id && saved.baseKey === regionKey(selected.region) ? saved : null;
  const override = drag ?? pendingSaved;
  const editRegion = selected ? (override?.id === selected.id ? override.region : selected.region) : null;
  const handles =
    selected && editRegion && handlesEnabled({ canEdit, hasSelection: true, tool, thermalToolActive }) ? regionPoints(editRegion, image) : null;

  /** Clic en la foto con una herramienta de daño nuevo; devuelve si lo usó. */
  const tap = (screen: Pt): boolean => {
    if (!drawType) return false;
    const p = screenToImage(screen, view);
    if (p.x < 0 || p.y < 0 || p.x > image.w || p.y > image.h) return true;
    // Recuadro alineado que no cabe en la foto: no se recorta (dejaría de ser rectángulo), se avisa.
    const first = boxAxis && drawType === "box" && draft?.type === "box" && !draft.ready ? draft.points[0] : undefined;
    if (first && boxAxis && toRegion("box", [first, p], image, { axis: boxAxis }) === null) {
      setNotice(ALIGNED_OUTSIDE);
      return true;
    }
    setNotice(null);
    setDraft((cur) => {
      if (cur?.ready) return cur;
      const base = cur && cur.type === drawType ? cur : { type: drawType, points: [], cursor: null, ready: false };
      if (drawType === "box") {
        if (base.points.length === 0) return { ...base, points: [p], cursor: p };
        const a = base.points[0]!;
        if (boxAxis) {
          // Lados medidos a lo largo del eje y de su perpendicular.
          const q = alignedBox(a, p, boxAxis);
          const side = (k: 1 | 3) => Math.hypot(q[k].x - a.x, q[k].y - a.y) * view.zoom;
          if (side(1) < MIN_BOX_PX || side(3) < MIN_BOX_PX) return base;
          if (toRegion("box", [a, p], image, { axis: boxAxis }) === null) return base;
        } else if (Math.abs(a.x - p.x) * view.zoom < MIN_BOX_PX || Math.abs(a.y - p.y) * view.zoom < MIN_BOX_PX) return base;
        return { ...base, points: [a, p], cursor: null, ready: true };
      }
      return { ...base, points: addVertex(base.points, p, DUP_PX / view.zoom), cursor: p };
    });
    return true;
  };

  const hover = (screen: Pt | null) => {
    if (!drawType) return;
    const cursor = screen ? screenToImage(screen, view) : null;
    // Actualización funcional: un movimiento justo después de un clic no debe pisar el vértice nuevo.
    setDraft((cur) => (!cur || cur.ready ? cur : { ...cur, cursor }));
  };

  /** Cierra el polígono; devuelve un aviso si faltan puntos. */
  const closePolygon = (): string | null => {
    if (!draft || draft.type !== "polygon" || draft.ready) return null;
    if (draft.points.length < MIN_POLYGON_POINTS) return `Marca al menos ${MIN_POLYGON_POINTS} puntos para cerrar.`;
    setDraft({ ...draft, cursor: null, ready: true });
    return null;
  };

  const draftRegion: Region | null = draft?.ready ? toRegion(draft.type, draft.points, image, { axis: boxAxis ?? undefined }) : null;

  // --- Asas ------------------------------------------------------------------------------------
  const pressStart = (screen: Pt): boolean => {
    if (!handles || !selected || !editRegion) return false;
    const i = nearestHandle(handles.map((h) => imageToScreen(h, view)), screen);
    if (i == null) return false;
    setDrag({ id: selected.id, index: i, start: editRegion, region: editRegion, from: screen, moved: false });
    return true;
  };

  const dragged = (d: NonNullable<typeof drag>, screen: Pt) =>
    dragVertex(d.start, d.index, screenToImage(d.from, view), screenToImage(screen, view), image);

  const pressMove = (screen: Pt) => {
    if (!drag) return;
    const moved = drag.moved || handleDragMoved(drag.from, screen);
    if (!moved) return;
    setDrag({ ...drag, moved, region: dragged(drag, screen) });
  };

  const pressEnd = async (screen: Pt | null) => {
    const d = drag;
    setDrag(null);
    if (!d || !screen || !selected) return;
    // Un clic sobre el asa (sin pasar el umbral) no edita nada.
    if (!d.moved && !handleDragMoved(d.from, screen)) return;
    const region = dragged(d, screen);
    if (regionKey(region) === regionKey(selected.region)) return;
    setSaved({ id: d.id, region, baseKey: regionKey(selected.region) });
    const ok = await onSaveRegion(d.id, region);
    if (!ok) setSaved(null);
  };

  return {
    // El borrador de un recuadro lleva el eje para dibujarse ya alineado.
    draft: draft ? { ...draft, axis: draft.type === "box" ? boxAxis : null } : null,
    draftRegion,
    clearDraft: () => {
      setDraft(null);
      setNotice(null);
    },
    /** Aviso del dibujo (recuadro alineado fuera de la foto); null sin aviso. */
    notice,
    tap,
    hover,
    closePolygon,
    handles,
    override: override ? { id: override.id, region: override.region } : null,
    pressStart,
    pressMove,
    pressEnd,
    dragging: drag != null,
  };
}
