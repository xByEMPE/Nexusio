"""Geometría de la tira Single Stop: posición de cada foto, ángulo de la pala y calibración (puro, sin E/S)."""
from __future__ import annotations

import math

import numpy as np

from nexus_desktop.singlestop.model import Shot

EARTH_RADIUS_M = 6_371_000.0
MIN_TRAVEL_PX = 1.0   # por debajo de esto no hay dirección de pala
ZERO_GPS_DEG = 1e-6   # latitud y longitud por debajo de esto: GPS a cero (sin posición)


class NoGeometry(ValueError):
    """La cara no tiene dirección de pala (fotos en la misma posición o sin posición)."""


def focal_px(width_px: int, focal_mm: float, sensor_width_mm: float) -> float:
    """Focal en píxeles a partir de la focal real y el ancho del sensor."""
    return width_px * focal_mm / sensor_width_mm


def shot_gsd_mm_px(distance_m: float, focal_mm: float, sensor_width_mm: float, width_px: int) -> float:
    """mm de pala por píxel de una foto tomada a `distance_m`."""
    return distance_m * 1000.0 * sensor_width_mm / (focal_mm * width_px)


def _filled(shots: list[Shot], getter, circular: bool = False) -> np.ndarray:
    """Valores de un campo por foto; los huecos se interpolan linealmente por `order`.

    Con `circular` (rumbos) los valores se desenvuelven respecto al primero conocido,
    dejando cada uno a ±180° de él, antes de interpolar. Lanza NoGeometry si faltan
    en más de la mitad de las fotos.
    """
    vals = [getter(s) for s in shots]
    known = [i for i, v in enumerate(vals) if v is not None]
    if not shots or len(known) * 2 < len(shots) or not known:
        raise NoGeometry("faltan datos de posición u orientación en la mayoría de las fotos")
    if circular:
        ref = vals[known[0]]
        for i in known:
            vals[i] = ref + (vals[i] - ref + 180.0) % 360.0 - 180.0
    if len(known) == len(vals):
        return np.array(vals, dtype=float)
    xs = np.array([shots[i].order for i in known], dtype=float)
    ys = np.array([vals[i] for i in known], dtype=float)
    idx = np.argsort(xs)
    return np.interp(np.array([s.order for s in shots], dtype=float), xs[idx], ys[idx])


def _located(shot: Shot) -> bool:
    """False si la foto trae el GPS a cero (latitud y longitud 0): su posición no vale."""
    return not (shot.lat is not None and shot.lon is not None
                and abs(shot.lat) < ZERO_GPS_DEG and abs(shot.lon) < ZERO_GPS_DEG)


def enu(shots: list[Shot]) -> np.ndarray:
    """(n, 3) metros este/norte/arriba respecto a la primera foto (aproximación plana).

    Las fotos con el GPS a cero cuentan como sin posición (latitud, longitud y altitud): se
    interpolan entre sus vecinas, o NoGeometry si son más de la mitad.
    """
    lat = _filled(shots, lambda s: s.lat if _located(s) else None)
    lon = _filled(shots, lambda s: s.lon if _located(s) else None)
    alt = _filled(shots, lambda s: s.alt_m if _located(s) else None)
    east = np.radians(lon - lon[0]) * math.cos(math.radians(lat[0])) * EARTH_RADIUS_M
    north = np.radians(lat - lat[0]) * EARTH_RADIUS_M
    return np.column_stack([east, north, alt - alt[0]])


def camera_axes(yaw_deg: float, pitch_deg: float) -> tuple[np.ndarray, np.ndarray]:
    """Ejes (derecha, arriba) de la cámara en ENU."""
    psi, theta = math.radians(yaw_deg), math.radians(pitch_deg)
    right = np.array([math.cos(psi), -math.sin(psi), 0.0])
    up = np.array([-math.sin(psi) * math.sin(theta), -math.cos(psi) * math.sin(theta), math.cos(theta)])
    return right, up


def image_offsets(shots: list[Shot], f_px: float) -> np.ndarray:
    """(n, 2) px de imagen sin girar (x derecha, y abajo) de cada foto respecto a la primera."""
    c = enu(shots)
    psi = float(np.median(_filled(shots, lambda s: s.yaw_deg, circular=True)))
    theta = float(np.median(_filled(shots, lambda s: s.pitch_deg)))
    d = float(np.median(_filled(shots, lambda s: s.distance_m)))
    if d <= 0:
        raise NoGeometry("distancia a la pala no válida")
    right, up = camera_axes(psi, theta)
    return np.column_stack([f_px * (c @ right) / d, -f_px * (c @ up) / d])


def blade_angle_deg(offsets: np.ndarray, root_to_tip: bool) -> float:
    """Ángulo (grados) que hay que girar la cara para dejar la punta arriba."""
    t = offsets[-1] - offsets[0] if root_to_tip else offsets[0] - offsets[-1]
    if float(np.hypot(t[0], t[1])) < MIN_TRAVEL_PX:
        raise NoGeometry("las fotos están en la misma posición: no hay dirección de pala")
    return math.degrees(math.atan2(t[0], -t[1]))


def rotate_offsets(offsets: np.ndarray, angle_deg: float) -> np.ndarray:
    """Gira los desplazamientos el ángulo dado."""
    a = math.radians(angle_deg)
    return offsets @ np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]]).T


def root_distances_from_path(shots: list[Shot], blade_length_m: float, root_to_tip: bool) -> list[float]:
    """Metros a la raíz por recorrido acumulado proyectado sobre el eje raíz→punta.

    El exceso (recorrido − longitud) se reparte por igual en los dos extremos; los
    valores pueden salirse de [0, longitud] y no se recortan.
    """
    c = enu(shots)
    axis = c[-1] - c[0]
    norm = float(np.linalg.norm(axis))
    if norm < 1e-6:
        raise NoGeometry("las fotos están en la misma posición: no hay dirección de pala")
    axis /= norm
    steps = np.diff(c, axis=0) @ axis
    cum = np.concatenate([[0.0], np.cumsum(steps)])
    excess = cum[-1] - blade_length_m
    s = cum - excess / 2.0
    return [float(v) for v in (s if root_to_tip else blade_length_m - s)]


def fit_calibration(center_rows: list[float], root_m: list[float],
                    blade_length_m: float) -> tuple[float, float, float]:
    """Recta fila = a + b · root_m por mínimos cuadrados -> (root_row, tip_row, mm_per_px)."""
    if len(center_rows) < 2 or len(set(root_m)) < 2:
        raise NoGeometry("faltan puntos distintos para calibrar")
    b, a = np.polyfit(np.array(root_m, dtype=float), np.array(center_rows, dtype=float), 1)
    if abs(b) < 1e-12:
        raise NoGeometry("calibración degenerada")
    return float(a), float(a + b * blade_length_m), float(1000.0 / abs(b))
