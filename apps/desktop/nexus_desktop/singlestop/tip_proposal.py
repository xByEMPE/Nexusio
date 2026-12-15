"""Propuesta de la punta de la pala sobre la tira Single Stop, con el modelo de segmentación.

El modelo mira solo el extremo de punta de la tira: una ventana de todo el ancho y WINDOW_RATIO
anchos de alto, que empieza en la primera fila con imagen (las filas negras que la reconstrucción
añade para incluir la punta no cuentan). De la máscara se toma la mancha más grande (el ruido se
descarta) y su fila más cercana al extremo es la punta. Si esa mancha toca el borde de la ventana
en ese extremo, la pala sigue fuera de la imagen: la punta no se ve y no se propone nada.
"""
from __future__ import annotations

import logging

import cv2
import numpy as np

log = logging.getLogger(__name__)

WINDOW_RATIO = 1.5    # alto de la ventana en anchos de tira (la última foto cabe de sobra)
BLACK_LEVEL = 10      # una fila cuyo píxel más claro no pasa de aquí es relleno negro


def content_rows(strip_bgr: np.ndarray) -> tuple[int, int] | None:
    """Primera y última fila con imagen (no relleno negro), o None si toda la tira es negra."""
    rows = np.flatnonzero(strip_bgr.reshape(strip_bgr.shape[0], -1).max(axis=1) > BLACK_LEVEL)
    if rows.size == 0:
        return None
    return int(rows[0]), int(rows[-1])


def propose_tip_row(strip_bgr: np.ndarray, segmenter, tip_at_top: bool) -> float | None:
    """Fila (de la tira) del extremo de la pala en el extremo de punta de la tira.

    None si no hay modelo, el modelo falla, la máscara está vacía o toca el borde de la tira en el
    extremo de la punta (la punta no se ve)."""
    if segmenter is None or strip_bgr is None or strip_bgr.ndim != 3 or strip_bgr.size == 0:
        return None
    content = content_rows(strip_bgr)
    if content is None:
        return None
    first, last = content
    width = strip_bgr.shape[1]
    size = max(1, min(last - first + 1, int(round(WINDOW_RATIO * width))))
    top = first if tip_at_top else last + 1 - size
    window = np.ascontiguousarray(strip_bgr[top:top + size])
    try:
        mask = np.asarray(segmenter.predict(window))
    except Exception as exc:  # modelo dañado, sin memoria…: el técnico coloca la punta a mano
        log.warning("No se pudo proponer la punta con el modelo (%s)", type(exc).__name__)
        return None
    if mask.shape[:2] != window.shape[:2]:
        return None
    count, labels, stats, _centroids = cv2.connectedComponentsWithStats((mask > 0).astype(np.uint8), connectivity=8)
    if count <= 1:   # solo el fondo
        return None
    blade = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    y0 = int(stats[blade, cv2.CC_STAT_TOP])
    y1 = y0 + int(stats[blade, cv2.CC_STAT_HEIGHT]) - 1
    if tip_at_top:
        return None if y0 == 0 else float(top + y0)
    return None if y1 == size - 1 else float(top + y1)
