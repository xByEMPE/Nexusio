"""Anclaje del radio de las fotos Single Stop en la raíz y la punta de la pala."""
from __future__ import annotations

import math

MAX_LENGTH_DIFF = 0.20
MIN_ROW_GAP_PX = 1.0


class AnchorError(ValueError):
    """Anclas inválidas (fuera de orden o de longitud incoherente)."""


def row_to_s(center_rows: list[float], s_m: list[float], row: float) -> float:
    """Convierte una fila de la tira en coordenada s (m) sobre el eje de la pala.

    Interpolación lineal por tramos entre los centros de las fotos, ordenados
    por fila. Se descartan las fotos con fila a menos de 1 px de la anterior o
    cuya s no sigue el sentido general; fuera del rango extrapola con la
    pendiente global de los puntos conservados.
    """
    if len(center_rows) != len(s_m):
        raise AnchorError("Las filas y las posiciones de las fotos no coinciden.")
    if len(center_rows) < 2:
        raise AnchorError("Se necesitan al menos dos fotos para ubicar la línea en la tira.")
    if not all(math.isfinite(v) for v in (*center_rows, *s_m, row)):
        raise AnchorError("Hay valores no numéricos en las filas o posiciones de las fotos.")
    pairs = sorted(zip(center_rows, s_m), key=lambda p: p[0])
    overall = pairs[-1][1] - pairs[0][1]
    if overall == 0:
        raise AnchorError("Las posiciones de las fotos no avanzan a lo largo de la pala.")
    sign = 1.0 if overall > 0 else -1.0
    kept = [pairs[0]]
    for r, s in pairs[1:]:
        if r - kept[-1][0] >= MIN_ROW_GAP_PX and (s - kept[-1][1]) * sign > 0:
            kept.append((r, s))
    if len(kept) < 2:
        raise AnchorError("No hay fotos suficientes con posiciones coherentes en la tira.")
    slope = (kept[-1][1] - kept[0][1]) / (kept[-1][0] - kept[0][0])
    if row <= kept[0][0]:
        return kept[0][1] + slope * (row - kept[0][0])
    if row >= kept[-1][0]:
        return kept[-1][1] + slope * (row - kept[-1][0])
    i = next(k for k in range(len(kept) - 1) if kept[k][0] <= row <= kept[k + 1][0])
    (r0, s0), (r1, s1) = kept[i], kept[i + 1]
    return s0 + (s1 - s0) * (row - r0) / (r1 - r0)


def length_error_pct(s_root: float, s_tip: float, blade_length_m: float) -> float:
    """Diferencia (%) entre la distancia raíz-punta marcada y la longitud de la pala."""
    return 100.0 * ((s_tip - s_root) - blade_length_m) / blade_length_m


def anchored_radii(
    s_m: list[float],
    blade_length_m: float,
    fallback_m: list[float | None],
    s_root: float | None,
    s_tip: float | None,
) -> tuple[list[float | None], str]:
    """Radio de cada foto anclado en la raíz y/o la punta; devuelve (radios, nivel)."""
    length = blade_length_m
    if not math.isfinite(length) or length <= 0:
        raise AnchorError("La longitud de la pala debe ser positiva.")
    if not all(math.isfinite(v) for v in s_m) or any(
        v is not None and not math.isfinite(v) for v in (s_root, s_tip)
    ):
        raise AnchorError("Hay valores no numéricos en las anclas o en las posiciones.")
    if s_root is None and s_tip is None:
        return list(fallback_m), "low"
    if s_root is not None and s_tip is not None:
        if s_tip <= s_root:
            raise AnchorError("La punta debe quedar más allá de la raíz.")
        if abs(length_error_pct(s_root, s_tip, length)) > MAX_LENGTH_DIFF * 100:
            raise AnchorError(
                "La distancia entre la raíz y la punta difiere más del 20 % de la longitud de la pala."
            )
        span = s_tip - s_root
        raw = [length * (s - s_root) / span for s in s_m]
        level = "high"
    elif s_root is not None:
        raw = [s - s_root for s in s_m]
        level = "medium"
    else:
        raw = [length - (s_tip - s) for s in s_m]
        level = "medium"
    return [min(max(r, 0.0), length) for r in raw], level
