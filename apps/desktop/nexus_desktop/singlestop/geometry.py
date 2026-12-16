"""Geometría de la tira Single Stop: posición de cada foto, ángulo de la pala y calibración (puro, sin E/S)."""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from nexus_desktop.singlestop.model import Shot

EARTH_RADIUS_M = 6_371_000.0
MIN_TRAVEL_PX = 1.0   # por debajo de esto no hay dirección de pala
ZERO_GPS_DEG = 1e-6   # latitud y longitud por debajo de esto: GPS a cero (sin posición)
MAX_ROLL_DEG = 30.0   # alabeo mayor que esto: dato erróneo, se usa 0
ROBUST_K = 3.0        # se descartan los puntos con residuo > ROBUST_K × la mediana de residuos
ROBUST_PASSES = 3
ROBUST_FLOOR_M = 1e-3  # umbral mínimo de descarte: el ruido numérico de una recta perfecta no descarta nada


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


def _distance(shot: Shot) -> float | None:
    """Distancia a la pala de una foto, o None si no vale (falta, ≤ 0 o no finita: fallo del láser).

    Una distancia que no vale se interpola entre las vecinas como un dato que falta.
    """
    d = shot.distance_m
    return d if d is not None and math.isfinite(d) and d > 0 else None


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


def usable_roll(roll_deg: float | None) -> float:
    """Alabeo que se usa: 0 si falta, no es finito o pasa de ±MAX_ROLL_DEG (dato erróneo)."""
    if roll_deg is None or not math.isfinite(roll_deg) or abs(roll_deg) > MAX_ROLL_DEG:
        return 0.0
    return float(roll_deg)


def camera_axes(yaw_deg: float, pitch_deg: float, roll_deg: float = 0.0) -> tuple[np.ndarray, np.ndarray]:
    """Ejes (derecha, arriba) de la cámara en ENU, en el orden rumbo → inclinación → alabeo.

    El alabeo positivo gira los dos ejes en sentido horario visto desde detrás de la cámara: el lado
    derecho de la foto baja. Con alabeo 0, los ejes de rumbo e inclinación solos.
    """
    psi, theta = math.radians(yaw_deg), math.radians(pitch_deg)
    right = np.array([math.cos(psi), -math.sin(psi), 0.0])
    up = np.array([-math.sin(psi) * math.sin(theta), -math.cos(psi) * math.sin(theta), math.cos(theta)])
    if roll_deg:
        phi = math.radians(roll_deg)
        right, up = (math.cos(phi) * right - math.sin(phi) * up,
                     math.cos(phi) * up + math.sin(phi) * right)
    return right, up


def image_offsets(shots: list[Shot], f_px: float) -> np.ndarray:
    """(n, 2) px de imagen sin girar (x derecha, y abajo) de cada foto respecto a la primera."""
    c = enu(shots)
    psi = float(np.median(_filled(shots, lambda s: s.yaw_deg, circular=True)))
    theta = float(np.median(_filled(shots, lambda s: s.pitch_deg)))
    d = float(np.median(_filled(shots, _distance)))
    if d <= 0:
        raise NoGeometry("distancia a la pala no válida")
    right, up = camera_axes(psi, theta)
    return np.column_stack([f_px * (c @ right) / d, -f_px * (c @ up) / d])


def view_direction(yaw_deg: float, pitch_deg: float) -> np.ndarray:
    """Dirección (ENU, unitaria) hacia la que mira la cámara."""
    psi, theta = math.radians(yaw_deg), math.radians(pitch_deg)
    return np.array([math.sin(psi) * math.cos(theta), math.cos(psi) * math.cos(theta), math.sin(theta)])


def look_points(shots: list[Shot]) -> np.ndarray:
    """(n, 3) ENU del punto al que mira cada foto: posición del dron + distancia × dirección de su
    cámara, respecto a la posición de la primera foto.

    Al empezar una cara el dron suele girar casi sin moverse: la cámara barre la pala aunque el
    GPS apenas cambie, y lo que sale en el centro de la foto es este punto, no la posición del
    dron. Sin rumbo, inclinación o distancia en la mayoría de las fotos, la posición del dron.
    """
    c = enu(shots)
    try:
        yaws = _filled(shots, lambda s: s.yaw_deg, circular=True)
        pitches = _filled(shots, lambda s: s.pitch_deg)
        dists = _filled(shots, _distance)
    except NoGeometry:
        return c
    looks = c + dists[:, None] * np.array([view_direction(y, p) for y, p in zip(yaws, pitches)])
    return looks - looks[0]


def _robust_line(c: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(punto, dirección unitaria, puntos conservados) de la recta que mejor ajusta `c`, descartando
    puntos alejados.

    Se ajusta con todos; luego, hasta ROBUST_PASSES veces, se reajusta solo con los puntos cuyo
    residuo (distancia a la recta) no supera ROBUST_K × la mediana de los residuos de todos. Nunca se
    ajusta con menos de la mitad de los puntos (ni con menos de dos).
    """
    keep = np.ones(len(c), dtype=bool)
    min_keep = max(2, (len(c) + 1) // 2)
    for n_pass in range(ROBUST_PASSES + 1):
        point = c[keep].mean(axis=0)
        direction = np.linalg.svd(c[keep] - point, full_matrices=False)[2][0]
        if n_pass == ROBUST_PASSES:
            break
        rel = c - point
        residuals = np.linalg.norm(rel - np.outer(rel @ direction, direction), axis=1)
        new_keep = residuals <= max(ROBUST_K * float(np.median(residuals)), ROBUST_FLOOR_M)
        if int(new_keep.sum()) < min_keep or np.array_equal(new_keep, keep):
            break
        keep = new_keep
    return point, direction, keep


def _oriented_line(c: np.ndarray, root_to_tip: bool) -> tuple[np.ndarray, np.ndarray]:
    """(punto, eje raíz → punta) de la recta robusta de `c`; ver `blade_axis`.

    El sentido sale de los puntos conservados: el signo de la covarianza entre el orden de captura y
    la coordenada sobre la recta. Un punto descartado o que vuelve atrás al final no le da la vuelta.
    """
    if len(c) < 2 or float(np.ptp(c, axis=0).max()) < 1e-6:
        raise NoGeometry("las fotos están en la misma posición: no hay dirección de pala")
    point, axis, keep = _robust_line(c)
    order = np.flatnonzero(keep).astype(float)
    along = (c[keep] - point) @ axis
    trend = float((order - order.mean()) @ (along - along.mean()))
    if abs(trend) < 1e-9:
        raise NoGeometry("las fotos no avanzan a lo largo de la pala: no hay dirección de pala")
    if trend < 0:
        axis = -axis
    return point, (axis if root_to_tip else -axis)


def blade_axis(c: np.ndarray, root_to_tip: bool) -> np.ndarray:
    """Eje 3D de la pala (unitario, de la raíz a la punta): la recta que mejor ajusta las posiciones.

    `c` son las posiciones ENU de las fotos en orden de captura; el avance a lo largo de la recta de
    los puntos conservados, en ese orden, da el sentido. El ajuste es robusto: una foto fuera de la
    línea (el dron todavía girando, un fallo del láser) se descarta y no inclina el eje (ver
    `_robust_line`).
    """
    return _oriented_line(c, root_to_tip)[1]


def axis_angle_deg(axis: np.ndarray, yaw_deg: float, pitch_deg: float, roll_deg: float = 0.0) -> float:
    """Ángulo (grados) que hay que girar una foto con ese rumbo, inclinación y alabeo para dejar el
    eje raíz→punta de la pala hacia arriba (mismo criterio que `blade_angle_deg`).

    Es también la dirección del eje en la foto: 0° = hacia arriba, positivo en sentido horario.
    """
    right, up = camera_axes(yaw_deg, pitch_deg, roll_deg)
    tx, ty = float(axis @ right), -float(axis @ up)
    if math.hypot(tx, ty) < 1e-6:
        raise NoGeometry("la pala va en la dirección de la cámara: no hay dirección en la foto")
    return math.degrees(math.atan2(tx, -ty))


@dataclass
class Layout:
    offsets: np.ndarray          # (n, 2) px de la cámara de referencia, sin girar, respecto a la primera foto
    angle_deg: float             # giro de la cara: deja la punta arriba en la cámara de referencia
    photo_angles: list[float]    # giro de cada foto con su propio rumbo, inclinación y alabeo útil
    yaw_deg: list[float]         # rumbo de cada foto (rellenado) y el de referencia
    reference_yaw_deg: float


def photo_layout(shots: list[Shot], f_px: float, root_to_tip: bool) -> Layout:
    """Posición y giro de cada foto en la tira, con la cámara de referencia de la cara.

    La cámara de referencia tiene el rumbo, la inclinación y la distancia medianos de la cara. Cada
    foto se coloca donde cae el punto al que mira (posición del dron + distancia × dirección de su
    propia cámara), proyectado en esa cámara: para las fotos que miran como la referencia es lo
    mismo que `image_offsets`; una foto tomada mientras el dron giraba se coloca donde miraba, no
    donde estaba el dron. Cada foto se gira lo que pide el eje 3D de la pala visto con su propia
    cámara (con su alabeo útil, `usable_roll`), así la pala queda vertical en todas; la cara (los
    desplazamientos) se gira con el eje visto desde la referencia, que es una cámara sin alabeo. El
    eje es la recta robusta de las posiciones del dron (`blade_axis`).
    """
    c = enu(shots)
    yaws = _filled(shots, lambda s: s.yaw_deg, circular=True)
    pitches = _filled(shots, lambda s: s.pitch_deg)
    dists = _filled(shots, _distance)
    psi, theta, d = float(np.median(yaws)), float(np.median(pitches)), float(np.median(dists))
    if d <= 0:
        raise NoGeometry("distancia a la pala no válida")
    right, up = camera_axes(psi, theta)
    axis = blade_axis(c, root_to_tip)
    targets = look_points(shots)
    offsets = np.column_stack([f_px * (targets @ right) / d, -f_px * (targets @ up) / d])
    rolls = [usable_roll(s.roll_deg) for s in shots]
    return Layout(offsets=offsets, angle_deg=axis_angle_deg(axis, psi, theta),
                  photo_angles=[axis_angle_deg(axis, y, p, r) for y, p, r in zip(yaws, pitches, rolls)],
                  yaw_deg=[float(y) for y in yaws], reference_yaw_deg=psi)


@dataclass
class PhotoAxis:
    axis_image_deg: float | None  # α: dirección raíz → punta en la foto, 0° = arriba, horario, (−180, 180];
                                  # None si la cámara mira a lo largo de la pala (sin dirección en la foto)
    axis_view_deg: float | None   # φ: ángulo entre el eje óptico y el eje raíz → punta, (0, 180); None igual
    s_m: float                    # coordenada del punto mirado sobre el eje (m), 0 en la primera foto
    depth_residual_m: float       # residuo sobre el eje óptico (positivo: el punto mirado, más allá del eje)
    side_residual_m: float        # residuo lateral (positivo: a la derecha del eje en la foto con la punta arriba)


def photo_axes(shots: list[Shot], root_to_tip: bool, fit_mask=None) -> list[PhotoAxis]:
    """Eje de la pala visto desde cada foto, para medir sobre su plano.

    El eje es la recta robusta de los puntos mirados (`blade_axis(look_points(shots), …)`), orientada
    de la raíz a la punta; cada foto lo ve con su rumbo, inclinación y alabeo útil. Los residuos son
    la separación del punto mirado respecto a la recta, descompuesta en el plano perpendicular al eje:
    a lo largo del eje óptico (la parte de él perpendicular al eje de la pala) y de lado.

    `fit_mask` (un booleano por foto): la recta se ajusta solo con las fotos marcadas (p. ej. las que
    están en la tira, sin las excluidas), pero α, φ, `s_m` y los residuos se dan para todas, contra
    esa recta. Sin él (o todo True), con todas.

    Una foto cuya cámara mira a lo largo de la pala no tiene dirección en la foto: α y φ quedan en
    None (conserva `s_m`); toda su separación es lateral (`side_residual_m` = distancia a la recta,
    `depth_residual_m` = 0). Lanza NoGeometry como `photo_layout`, o si eso pasa en todas las fotos.
    """
    yaws = _filled(shots, lambda s: s.yaw_deg, circular=True)
    pitches = _filled(shots, lambda s: s.pitch_deg)
    dists = _filled(shots, _distance)
    if float(np.median(dists)) <= 0:
        raise NoGeometry("distancia a la pala no válida")
    looks = look_points(shots)
    if fit_mask is None:
        fitted = looks
    else:
        mask = np.asarray(fit_mask, dtype=bool)
        if mask.shape != (len(shots),):
            raise ValueError("fit_mask debe tener un valor por foto")
        fitted = looks[mask]
    point, axis = _oriented_line(fitted, root_to_tip)
    out = []
    for look, yaw, pitch, shot in zip(looks, yaws, pitches, shots):
        rel = look - point
        residual = rel - float(rel @ axis) * axis
        s_m = float((look - looks[0]) @ axis)
        f = view_direction(yaw, pitch)
        cos_phi = float(np.clip(f @ axis, -1.0, 1.0))
        f_perp = f - cos_phi * axis
        norm = float(np.linalg.norm(f_perp))
        try:
            alpha = axis_angle_deg(axis, yaw, pitch, usable_roll(shot.roll_deg)) if norm >= 1e-6 else None
        except NoGeometry:
            alpha = None
        if alpha is None:
            out.append(PhotoAxis(axis_image_deg=None, axis_view_deg=None, s_m=s_m, depth_residual_m=0.0,
                                 side_residual_m=float(np.linalg.norm(residual))))
            continue
        if alpha <= -180.0:
            alpha += 360.0
        f_perp /= norm
        out.append(PhotoAxis(axis_image_deg=alpha, axis_view_deg=math.degrees(math.acos(cos_phi)), s_m=s_m,
                             depth_residual_m=float(residual @ f_perp),
                             side_residual_m=float(residual @ np.cross(f_perp, axis))))
    if all(a.axis_image_deg is None for a in out):
        raise NoGeometry("la pala va en la dirección de la cámara: no hay dirección en la foto")
    return out


def turning_photos(layout: Layout, limit_deg: float) -> list[int]:
    """Fotos cuyo rumbo se aparta más de `limit_deg` del de referencia (el dron todavía giraba)."""
    return [i for i, y in enumerate(layout.yaw_deg)
            if abs((y - layout.reference_yaw_deg + 180.0) % 360.0 - 180.0) > limit_deg]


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

    El recorrido es el de los puntos a los que miran las fotos (`look_points`), lo que sale en el
    centro de cada una; con todas las fotos mirando igual es el del dron. El exceso (recorrido −
    longitud) se reparte por igual en los dos extremos; los valores pueden salirse de
    [0, longitud] y no se recortan.
    """
    c = look_points(shots)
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
