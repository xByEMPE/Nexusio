"""Limpieza de la máscara del modelo y comprobación con la geometría de Single Stop (puro, sin E/S).

El modelo de segmentación falla en fotos que miran hacia abajo con bosque y torre de fondo: marca
trozos de suelo o de torre como pala. El importador ya sabe dónde está la pala en cada foto: el láser
apunta al centro de la foto, así que la pala pasa por el centro, y en la foto girada (`rotate_image`
con su giro de `layout.photo_angles`) la pala es vertical.

- `clean_blade_mask` se queda con una sola región (la que pasa por el ancla o, sin ancla, la mayor)
  y rellena sus huecos.
- `check_blade_mask` comprueba la máscara ya limpia de la foto girada contra esa geometría. Ante la
  duda se descarta: una foto sin máscara se une solo con su posición.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import cv2
import numpy as np

ANCHOR_REACH = 0.10       # distancia máxima de la pala al ancla (al centro), en fracción del lado menor de la imagen
MIN_COVERAGE = 0.02       # la pala cubre al menos esta fracción de la zona válida de la foto girada
MAX_COVERAGE = 0.90       # y como mucho esta: más, el modelo marcó casi toda la foto
MAX_TILT_DEG = 20.0       # desviación máxima de la línea central de la pala respecto a la vertical
MIN_LINE_ROWS = 20        # filas mínimas de la línea central (o de un borde) para medir su dirección
MIN_LINE_FRACTION = 0.10  # o esta fracción del alto de la zona válida, si es mayor
MIN_RUN_WIDTH = 0.9       # filas de la línea central más estrechas que esto × la mediana: extremos, no cuentan
MIN_ELONGATION = 1.2      # eje mayor / eje menor por debajo de esto, sin cruzar la foto: sin dirección definida

SMALL = "pala ausente o muy pequeña"
LARGE = "cubre casi toda la foto"
OFF_CENTRE = "no pasa por el centro"
NO_DIRECTION = "sin dirección definida"
TILTED = "no va en la dirección de la pala"
BLOB = "mancha más ancha que larga"


@dataclass(frozen=True)
class MaskCheck:
    ok: bool
    reason: str | None        # motivo del descarte (texto corto), None si `ok`
    tilt_deg: float | None    # desviación de la línea central (o del borde visible) respecto a la vertical;
                              # None sin dirección medible
    coverage: float           # fracción de la zona válida cubierta por la pala


def _fill_holes(region: np.ndarray) -> np.ndarray:
    """Región booleana con sus huecos interiores rellenos (fondo que no llega al borde de la imagen)."""
    h, w = region.shape
    outside = np.zeros((h + 2, w + 2), np.uint8)
    outside[1:-1, 1:-1] = region
    cv2.floodFill(outside, np.zeros((h + 4, w + 4), np.uint8), (0, 0), 255)   # fondo exterior (4-vecinos)
    return region | (outside[1:-1, 1:-1] == 0)


def clean_blade_mask(mask: np.ndarray, anchor: tuple[float, float] | None = None) -> np.ndarray:
    """Máscara uint8 0/255 del mismo tamaño con una sola región y sus huecos rellenos.

    La región es la que contiene el punto `anchor` (x, y); si ninguna lo contiene, la más cercana de
    las que quedan a menos de ANCHOR_REACH del lado menor de la imagen; si tampoco, la máscara sale
    vacía. Sin `anchor`, la de mayor área."""
    blade = np.asarray(mask) > 0
    out = np.zeros(blade.shape[:2], np.uint8)
    count, labels, stats, _centroids = cv2.connectedComponentsWithStats(blade.astype(np.uint8), connectivity=8)
    if count <= 1:   # solo el fondo
        return out
    if anchor is None:
        chosen = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    else:
        h, w = labels.shape
        ax, ay = float(anchor[0]), float(anchor[1])
        col, row = int(round(ax)), int(round(ay))
        chosen = int(labels[row, col]) if 0 <= row < h and 0 <= col < w else 0
        if chosen == 0:
            ys, xs = np.nonzero(labels)
            distance = np.hypot(xs - ax, ys - ay)
            nearest = np.full(count, np.inf)
            np.minimum.at(nearest, labels[ys, xs], distance)
            best = int(np.argmin(nearest))
            if not nearest[best] <= ANCHOR_REACH * min(h, w):
                return out
            chosen = best
    out[_fill_holes(labels == chosen)] = 255
    return out


def _spans(found: dict[int, tuple[int, int]], inside: np.ndarray) -> bool:
    """La pala seguida (`_tracked_runs`) va de arriba abajo de la zona válida: llega, con un píxel de
    margen, a la primera y a la última fila válida de la columna central. Los lados inclinados de la
    zona válida de una foto girada no cuentan como arriba ni abajo."""
    column = np.flatnonzero(inside[:, int(round((inside.shape[1] - 1) / 2.0))])
    if not found or column.size == 0:
        return False
    return min(found) <= column[0] + 1 and max(found) >= column[-1] - 1


def _elongation(blade: np.ndarray) -> float:
    """Eje mayor / eje menor de la región por momentos de segundo orden (1 para un círculo)."""
    m = cv2.moments(blade.astype(np.uint8), binaryImage=True)
    mu20, mu02, mu11 = m["mu20"], m["mu02"], m["mu11"]
    half_diff = math.hypot((mu20 - mu02) / 2.0, mu11)
    mean = (mu20 + mu02) / 2.0
    minor = mean - half_diff
    return math.sqrt((mean + half_diff) / minor) if minor > 0 else math.inf


def _row_runs(row: np.ndarray) -> list[tuple[int, int]]:
    """Tramos [x0, x1] de píxeles de la región en una fila."""
    cuts = np.flatnonzero(np.diff(np.concatenate(([0], row.astype(np.int8), [0]))))
    return [(int(a), int(b) - 1) for a, b in zip(cuts[::2], cuts[1::2])]


def _tracked_runs(blade: np.ndarray) -> dict[int, tuple[int, int]]:
    """Tramo de la región en cada fila, siguiendo la pala desde la fila central.

    Empieza con el tramo que contiene el centro (o el más cercano) y sube y baja tomando en cada fila
    el tramo que continúa el de la fila anterior (se tocan, también en diagonal; si hay varios, el de
    más columnas en común). Se detiene en la primera fila sin continuación."""
    h, w = blade.shape
    cy, cx = int(round((h - 1) / 2.0)), (w - 1) / 2.0
    runs = _row_runs(blade[cy])
    if not runs:
        return {}
    start = min(runs, key=lambda t: 0.0 if t[0] <= cx <= t[1] else min(abs(t[0] - cx), abs(t[1] - cx)))
    found = {cy: start}
    for step in (-1, 1):
        prev, r = start, cy + step
        while 0 <= r < h:
            nxt = [t for t in _row_runs(blade[r]) if t[0] <= prev[1] + 1 and t[1] >= prev[0] - 1]
            if not nxt:
                break
            prev = max(nxt, key=lambda t: min(t[1], prev[1]) - max(t[0], prev[0]))
            found[r] = prev
            r += step
    return found


def _line_tilt(blade: np.ndarray, inside: np.ndarray,
               found: dict[int, tuple[int, int]]) -> tuple[float | None, bool]:
    """(desviación respecto a la vertical, en grados, de la recta ajustada por mínimos cuadrados por filas
    a la línea central de la pala, o None; la pala se sigue en filas suficientes).

    Con menos filas que max(MIN_LINE_ROWS, MIN_LINE_FRACTION del alto de la zona válida) no se mide.

    En una fila donde el tramo llega al límite de la zona válida ese lado no es borde de la pala: con
    los dos bordes a la vista en filas suficientes se ajustan los puntos medios (sin las filas más
    estrechas que MIN_RUN_WIDTH × la mediana: los extremos de la región desvían la línea); si no, el
    borde que se ve (izquierdo o derecho, el de más filas) en las filas donde ese borde está a la vista;
    si ninguno se ve en filas suficientes, None con la pala seguida (llena la foto de lado a lado).
    `found`: tramos de `_tracked_runs`."""
    valid_rows = int(np.count_nonzero(inside.any(axis=1)))
    needed = max(MIN_LINE_ROWS, math.ceil(MIN_LINE_FRACTION * valid_rows))
    if len(found) < needed:
        return None, False
    w = blade.shape[1]
    rows = np.array(sorted(found))
    x0 = np.array([found[r][0] for r in rows])
    x1 = np.array([found[r][1] for r in rows])
    left = (x0 > 0) & inside[rows, np.maximum(x0 - 1, 0)]          # borde izquierdo de la pala, no de la foto
    right = (x1 < w - 1) & inside[rows, np.minimum(x1 + 1, w - 1)]
    both = left & right
    if both.any():
        widths = x1 - x0 + 1
        both &= widths >= MIN_RUN_WIDTH * float(np.median(widths[both]))
    if np.count_nonzero(both) >= needed:
        ys, xs = rows[both], (x0[both] + x1[both]) / 2.0
    else:
        edge, xe = (left, x0) if np.count_nonzero(left) >= np.count_nonzero(right) else (right, x1)
        if np.count_nonzero(edge) < needed:
            return None, True
        ys, xs = rows[edge], xe[edge]
    slope = float(np.polyfit(ys.astype(float), xs.astype(float), 1)[0])
    return math.degrees(math.atan(abs(slope))), True


def check_blade_mask(mask_turned: np.ndarray, valid: np.ndarray | None = None) -> MaskCheck:
    """Comprueba la máscara ya limpia (`clean_blade_mask`) de la foto girada: pala vertical que pasa
    por el centro de la imagen (el punto del láser). `valid`: zona con imagen de la foto girada
    (`rotate_image`); sin ella, toda la imagen.

    La dirección es la de la línea central de la pala (`_line_tilt`). Sin filas suficientes para seguirla
    la máscara se descarta («sin dirección definida»). Si se sigue pero ningún borde se ve en filas
    suficientes, también, salvo que la pala seguida vaya de arriba abajo de la zona válida (`_spans`) y
    no cubra más de MAX_COVERAGE: la pala llena la foto y nada contradice la geometría (`ok`,
    `tilt_deg` None). También es «sin dirección definida» una región con los ejes casi iguales
    (MIN_ELONGATION, una mancha redonda) que no va de arriba abajo."""
    inside = np.ones(mask_turned.shape[:2], bool) if valid is None else np.asarray(valid) > 0
    blade = (np.asarray(mask_turned) > 0) & inside
    area = int(np.count_nonzero(inside))
    coverage = float(np.count_nonzero(blade)) / area if area else 0.0
    if not blade.any() or coverage < MIN_COVERAGE:
        return MaskCheck(False, SMALL, None, coverage)
    found = _tracked_runs(blade)
    # de arriba abajo de la zona válida: la pala cruza la foto aunque sea más ancha que larga
    crosses = _spans(found, inside)
    round_blob = not crosses and _elongation(blade) < MIN_ELONGATION
    tilt_deg, tracked = (None, False) if round_blob else _line_tilt(blade, inside, found)
    if coverage > MAX_COVERAGE:
        return MaskCheck(False, LARGE, tilt_deg, coverage)
    h, w = blade.shape
    cx, cy = (w - 1) / 2.0, (h - 1) / 2.0
    cols = np.flatnonzero(blade[int(round(cy))])
    if cols.size == 0 or float(np.min(np.abs(cols - cx))) > ANCHOR_REACH * min(h, w):
        return MaskCheck(False, OFF_CENTRE, tilt_deg, coverage)
    if tilt_deg is None:
        if tracked and crosses and coverage <= MAX_COVERAGE:   # llena la foto: ningún borde que medir
            return MaskCheck(True, None, None, coverage)
        return MaskCheck(False, NO_DIRECTION, None, coverage)
    if tilt_deg > MAX_TILT_DEG:
        return MaskCheck(False, TILTED, tilt_deg, coverage)
    per_row = np.count_nonzero(blade, axis=1)
    rows = np.flatnonzero(per_row)
    extent = int(rows[-1] - rows[0] + 1)
    if extent < float(np.median(per_row[rows])) and not crosses:
        return MaskCheck(False, BLOB, tilt_deg, coverage)
    return MaskCheck(True, None, tilt_deg, coverage)
