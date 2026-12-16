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
MAX_TILT_DEG = 20.0       # desviación máxima del eje mayor de la pala respecto a la vertical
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
    tilt_deg: float | None    # desviación del eje mayor respecto a la vertical; None sin dirección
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


def _touches(blade: np.ndarray, inside: np.ndarray, step: int) -> bool:
    """La región toca el borde de la zona válida por arriba (`step` = -1) o por abajo (+1)."""
    beyond = np.ones_like(inside)          # vecino fuera de la imagen: borde
    if step < 0:
        beyond[1:] = ~inside[:-1]
    else:
        beyond[:-1] = ~inside[1:]
    return bool(np.any(blade & beyond))


def _axis(blade: np.ndarray) -> tuple[float, float]:
    """(desviación del eje mayor respecto a la vertical en grados, eje mayor / eje menor) por momentos."""
    m = cv2.moments(blade.astype(np.uint8), binaryImage=True)
    mu20, mu02, mu11 = m["mu20"], m["mu02"], m["mu11"]
    half_diff = math.hypot((mu20 - mu02) / 2.0, mu11)
    mean = (mu20 + mu02) / 2.0
    major, minor = mean + half_diff, mean - half_diff
    elongation = math.sqrt(major / minor) if minor > 0 else math.inf
    theta = 0.5 * math.degrees(math.atan2(2.0 * mu11, mu20 - mu02))   # eje mayor respecto al eje x
    return abs(90.0 - abs(theta)), elongation


def check_blade_mask(mask_turned: np.ndarray, valid: np.ndarray | None = None) -> MaskCheck:
    """Comprueba la máscara ya limpia (`clean_blade_mask`) de la foto girada: pala vertical que pasa
    por el centro de la imagen (el punto del láser). `valid`: zona con imagen de la foto girada
    (`rotate_image`); sin ella, toda la imagen.

    Además de los cinco motivos del diseño (vacía o pequeña, casi toda la foto, no pasa por el centro,
    inclinada, mancha), una región con los ejes casi iguales (MIN_ELONGATION) que no cruza la foto de
    arriba abajo no tiene dirección que comprobar y se descarta («sin dirección definida»)."""
    inside = np.ones(mask_turned.shape[:2], bool) if valid is None else np.asarray(valid) > 0
    blade = (np.asarray(mask_turned) > 0) & inside
    area = int(np.count_nonzero(inside))
    coverage = float(np.count_nonzero(blade)) / area if area else 0.0
    if not blade.any() or coverage < MIN_COVERAGE:
        return MaskCheck(False, SMALL, None, coverage)
    tilt, elongation = _axis(blade)
    # de arriba abajo de la zona válida: la pala cruza la foto aunque sea más ancha que larga
    crosses = _touches(blade, inside, -1) and _touches(blade, inside, 1)
    tilt_deg = tilt if elongation >= MIN_ELONGATION or crosses else None
    if coverage > MAX_COVERAGE:
        return MaskCheck(False, LARGE, tilt_deg, coverage)
    h, w = blade.shape
    cx, cy = (w - 1) / 2.0, (h - 1) / 2.0
    cols = np.flatnonzero(blade[int(round(cy))])
    if cols.size == 0 or float(np.min(np.abs(cols - cx))) > ANCHOR_REACH * min(h, w):
        return MaskCheck(False, OFF_CENTRE, tilt_deg, coverage)
    if tilt_deg is None:
        return MaskCheck(False, NO_DIRECTION, None, coverage)
    if tilt_deg > MAX_TILT_DEG:
        return MaskCheck(False, TILTED, tilt_deg, coverage)
    per_row = np.count_nonzero(blade, axis=1)
    rows = np.flatnonzero(per_row)
    extent = int(rows[-1] - rows[0] + 1)
    if extent < float(np.median(per_row[rows])) and not crosses:
        return MaskCheck(False, BLOB, tilt_deg, coverage)
    return MaskCheck(True, None, tilt_deg, coverage)
