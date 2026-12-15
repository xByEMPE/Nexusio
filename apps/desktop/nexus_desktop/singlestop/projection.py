"""Proyección de un píxel de una foto Single Stop sobre el plano de la pala (puro, sin E/S).

Mismas fórmulas que el portal. Base de la cámara: x derecha, y abajo, z hacia delante. El eje
raíz → punta de la pala, visto desde la cámara, es `a = (sen φ·sen α, −sen φ·cos α, cos φ)` con
α = `axis_image_deg` (0° = hacia arriba en la foto, positivo en sentido horario) y φ =
`axis_view_deg` (ángulo entre el eje óptico y el eje de la pala). El plano de la pala contiene `a`
y el punto mirado `P = (0, 0, d)`, con `d = F·g` (mm): a esa distancia un píxel del centro mide g mm.
"""
from __future__ import annotations

import math

PARALLEL_TOL = 0.1    # ρ·n < PARALLEL_TOL·|ρ|: rayo casi paralelo al plano de la pala (o que lo corta
                      # por detrás): sin medida. Misma regla que el portal.


def pixel_to_blade(x: float, y: float, axis_image_deg: float, axis_view_deg: float,
                   focal_px: float, gsd_mm_px: float) -> tuple[float, float] | None:
    """(longitudinal, transversal) en mm sobre el plano de la pala del píxel (x, y), relativo al
    centro de la foto (x derecha, y abajo), respecto al punto mirado. Longitudinal hacia la punta;
    transversal ≥ 0. None si algún dato no es finito, F ≤ 0, g ≤ 0 o el rayo es casi paralelo al
    plano o no lo corta por delante (`PARALLEL_TOL`).
    """
    vals = (x, y, axis_image_deg, axis_view_deg, focal_px, gsd_mm_px)
    try:
        if not all(math.isfinite(float(v)) for v in vals):
            return None
    except (TypeError, ValueError):
        return None
    if gsd_mm_px <= 0 or focal_px <= 0:
        return None
    al, ph = math.radians(axis_image_deg), math.radians(axis_view_deg)
    a = (math.sin(ph) * math.sin(al), -math.sin(ph) * math.cos(al), math.cos(ph))
    c = math.cos(ph)
    n = (-c * a[0], -c * a[1], 1.0 - c * a[2])
    norm = math.sqrt(n[0] ** 2 + n[1] ** 2 + n[2] ** 2)
    if norm <= 0 or not math.isfinite(norm):
        return None
    n = (n[0] / norm, n[1] / norm, n[2] / norm)
    b = (n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0])
    d = focal_px * gsd_mm_px
    rho = (x, y, focal_px)
    rho_n = rho[0] * n[0] + rho[1] * n[1] + rho[2] * n[2]
    if rho_n < PARALLEL_TOL * math.sqrt(rho[0] ** 2 + rho[1] ** 2 + rho[2] ** 2):
        return None
    t = d * n[2] / rho_n
    v = (t * rho[0], t * rho[1], t * rho[2] - d)       # X − P
    long_mm = v[0] * a[0] + v[1] * a[1] + v[2] * a[2]
    trans_mm = abs(v[0] * b[0] + v[1] * b[1] + v[2] * b[2])
    if not (math.isfinite(long_mm) and math.isfinite(trans_mm)):
        return None
    return long_mm, trans_mm
