"""Telemetría de una foto a partir de su EXIF (`exiftool -n`): posición, altitud, orientación de la
cámara y distancia del láser (módulo puro).

- Posición: GPSLatitude/GPSLongitude (exiftool -n los da con signo). Se exige que sean válidos
  (finitos, dentro de rango y NO el par 0,0).
- Altitud: GPSAltitude y, si no existe, RelativeAltitude.
- Cabeceo/alabeo/guiñada: GimbalPitch/Roll/YawDegree (o CameraPitch/Roll, FlightYawDegree). Pitch y
  roll se limitan a ±180; yaw se normaliza a [0, 360). Si faltan quedan en 0 con una advertencia.
- Distancia: LRFTargetDistance (o MeasuredDistanceToBlade), tal como viene (`distance_raw`); válida
  si 0 < d <= 7 m (`distance_ok`), o hasta el máximo que se pida (`max_distance`: 30 m en la subida de
  Single Stop). Aquí nunca se inventa.

La usan el Excel de la inspección (Standard y Single Stop) y el origen «carpeta de fotos» de Single
Stop, para que los dos lean y formateen igual los mismos metadatos.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

from nexus_desktop.domain.exif import num

DISTANCE_MIN_M = 0.0  # exclusivo: 0 no es una medición
DISTANCE_MAX_M = 7.0  # inclusivo
ALT_KEYS = ("GPSAltitude", "RelativeAltitude")
PITCH_KEYS = ("GimbalPitchDegree", "CameraPitch")
ROLL_KEYS = ("GimbalRollDegree", "CameraRoll")
YAW_KEYS = ("GimbalYawDegree", "FlightYawDegree")
DISTANCE_KEYS = ("LRFTargetDistance", "MeasuredDistanceToBlade")


@dataclass
class Telemetry:
    lat: float | None = None
    lon: float | None = None
    alt: float | None = None
    pitch: float = 0.0
    roll: float = 0.0
    yaw: float = 0.0
    distance_raw: float | None = None   # tal como viene del EXIF (puede estar fuera de rango)
    errors: list[str] = field(default_factory=list)    # impiden enviar la secuencia
    warnings: list[str] = field(default_factory=list)  # se envía, pero el usuario debe saberlo
    distance_max: float = DISTANCE_MAX_M  # tope de la distancia válida (inclusivo)

    @property
    def distance_ok(self) -> bool:
        return in_range(self.distance_raw, self.distance_max)


def in_range(distance: float | None, max_m: float = DISTANCE_MAX_M) -> bool:
    return distance is not None and math.isfinite(distance) and DISTANCE_MIN_M < distance <= max_m


def first_number(meta: dict, *keys: str) -> float | None:
    """Primer valor numérico (finito) de `keys` en `meta`; None si ninguna lo tiene."""
    for key in keys:
        value = num(meta.get(key))
        if value is not None:
            return value
    return None


def _valid_position(lat: float | None, lon: float | None) -> bool:
    return (lat is not None and lon is not None and not (lat == 0 and lon == 0)
            and -90 <= lat <= 90 and -180 <= lon <= 180)


def read_telemetry(meta: dict | None, max_distance: float = DISTANCE_MAX_M) -> Telemetry:
    """Telemetría de una imagen. `meta` None/vacío (exiftool no pudo leerla) => error.
    `max_distance`: tope de la distancia válida (7 m; 30 m en la subida de Single Stop)."""
    t = Telemetry(distance_max=max_distance)
    if not meta:
        t.errors.append("No se pudo leer el EXIF de la primera imagen (exiftool no devolvió metadatos).")
        return t
    lat, lon = num(meta.get("GPSLatitude")), num(meta.get("GPSLongitude"))
    if _valid_position(lat, lon):
        t.lat, t.lon = lat, lon
    else:
        shown = f"{lat}, {lon}" if lat is not None or lon is not None else "sin dato"
        t.errors.append(f"GPS no válido en la primera imagen ({shown}).")
    t.alt = first_number(meta, *ALT_KEYS)
    if t.alt is None:
        t.errors.append("Sin altitud (GPSAltitude/RelativeAltitude) en la primera imagen.")

    def angle(label: str, keys: tuple[str, ...]) -> float | None:
        value = first_number(meta, *keys)
        if value is None:
            t.warnings.append(f"Sin {label} en el EXIF: se envía 0.")
        return value

    pitch, roll, yaw = (angle("cabeceo (pitch)", PITCH_KEYS), angle("alabeo (roll)", ROLL_KEYS),
                        angle("guiñada (yaw)", YAW_KEYS))

    def clip(label: str, value: float | None) -> float:
        if value is None:
            return 0.0
        clipped = max(-180.0, min(180.0, value))
        if clipped != value:
            t.warnings.append(f"{label} {value:g} fuera de ±180: se envía recortado a {clipped:g}.")
        return clipped

    t.pitch, t.roll = clip("Cabeceo (pitch)", pitch), clip("Alabeo (roll)", roll)
    t.yaw = (yaw % 360.0) if yaw is not None else 0.0

    status = meta.get("LRFStatus")
    t.distance_raw = first_number(meta, *DISTANCE_KEYS)
    if not in_range(t.distance_raw, max_distance):
        why = f" (estado del láser: {status})" if status not in (None, "", "Normal") else ""
        shown = "sin dato" if t.distance_raw is None else f"{t.distance_raw:g} m"
        t.warnings.append(f"Distancia al aguijón {shown} no válida (debe ser mayor a 0 y hasta "
                          f"{max_distance:g} m){why}.")
    return t
