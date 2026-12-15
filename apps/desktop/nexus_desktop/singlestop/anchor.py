"""Anclaje del radio de las fotos Single Stop en la raíz y la punta de la pala."""
from __future__ import annotations

MAX_LENGTH_DIFF = 0.20


class AnchorError(ValueError):
    """Anclas inválidas (fuera de orden o de longitud incoherente)."""


def row_to_s(center_rows: list[float], s_m: list[float], row: float) -> float:
    """Convierte una fila de la tira en coordenada s (m) sobre el eje de la pala.

    Interpolación lineal por tramos entre los centros de las fotos, ordenados
    por fila; fuera del rango extrapola con la pendiente del tramo extremo.
    """
    if len(center_rows) != len(s_m):
        raise AnchorError("Las filas y las posiciones de las fotos no coinciden.")
    if len(center_rows) < 2:
        raise AnchorError("Se necesitan al menos dos fotos para ubicar la línea en la tira.")
    pairs = sorted(zip(center_rows, s_m), key=lambda p: p[0])
    for (r0, _), (r1, _) in zip(pairs, pairs[1:]):
        if r1 == r0:
            raise AnchorError("Dos fotos tienen el mismo centro en la tira.")
    if row <= pairs[0][0]:
        (r0, s0), (r1, s1) = pairs[0], pairs[1]
    elif row >= pairs[-1][0]:
        (r0, s0), (r1, s1) = pairs[-2], pairs[-1]
    else:
        i = next(k for k in range(len(pairs) - 1) if pairs[k][0] <= row <= pairs[k + 1][0])
        (r0, s0), (r1, s1) = pairs[i], pairs[i + 1]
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
