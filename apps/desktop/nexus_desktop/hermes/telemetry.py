"""Telemetría de una secuencia para Hermes (`droneStandardModel`) a partir del EXIF de su primera
imagen (módulo puro).

Criterio del importador anterior, con las correcciones acordadas:
- Posición: GPSLatitude/GPSLongitude (exiftool -n los da con signo). Se exige que sean válidos
  (finitos, dentro de rango y NO el par 0,0): el importador anterior enviaba 0 sin avisar.
- Altitud: GPSAltitude y, si no existe, RelativeAltitude.
- Cabeceo/alabeo/guiñada: GimbalPitch/Roll/YawDegree (o CameraPitch/Roll, FlightYawDegree). Pitch y
  roll se limitan a ±180; yaw se normaliza a [0, 360). Si faltan, se envía 0 y queda una advertencia.
- Distancia al aguijón: LRFTargetDistance (o MeasuredDistanceToBlade). El valor REAL se conserva
  siempre que sea válido: 0 < d <= 7 m (también los de 3.1 a 3.9 m). Ausente, 0 o mayor a 7 m no es
  válida: aquí NUNCA se inventa (`distance_ok` False y la secuencia queda bloqueada hasta que el
  usuario la corrija o pida explícitamente sustituir por 4.5 m). El blindado del Excel
  (`hermes/excel.py`) sustituye esos casos por un aleatorio en [4, 5] antes de llegar aquí.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

from nexus_desktop.domain.exif import num

DISTANCE_MIN_M = 0.0  # exclusivo: 0 no es una medición
DISTANCE_MAX_M = 7.0  # inclusivo
DEFAULT_DISTANCE_M = 4.5  # solo si el usuario pide expresamente sustituir
HERMES_EXIF_FIELDS = ("Date", "FNumber", "FocalLengthIn35mmFormat")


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

    @property
    def distance_ok(self) -> bool:
        return in_range(self.distance_raw)


def in_range(distance: float | None) -> bool:
    return distance is not None and math.isfinite(distance) and DISTANCE_MIN_M < distance <= DISTANCE_MAX_M


def _first(meta: dict, *keys: str) -> float | None:
    for key in keys:
        value = num(meta.get(key))
        if value is not None:
            return value
    return None


def _valid_position(lat: float | None, lon: float | None) -> bool:
    return (lat is not None and lon is not None and not (lat == 0 and lon == 0)
            and -90 <= lat <= 90 and -180 <= lon <= 180)


def missing_hermes_exif(meta: dict) -> list[str]:
    """Campos que Hermes exige y no están en el EXIF: Date, FNumber, FocalLengthIn35mmFormat."""
    has_date = any(meta.get(k) not in (None, "") for k in ("DateTimeOriginal", "CreateDate", "DateTime", "ModifyDate"))
    missing = [] if has_date else ["Date"]
    if num(meta.get("FNumber")) is None:
        missing.append("FNumber")
    focal = num(meta.get("FocalLengthIn35mmFormat"))
    if focal is None or focal <= 0:
        missing.append("FocalLengthIn35mmFormat")
    return missing


def from_exif(meta: dict | None, check_hermes_exif: bool = True) -> Telemetry:
    """Telemetría de una imagen. `meta` None/vacío (exiftool no pudo leerla) => error."""
    t = Telemetry()
    if not meta:
        t.errors.append("No se pudo leer el EXIF de la primera imagen (exiftool no devolvió metadatos).")
        return t
    lat, lon = num(meta.get("GPSLatitude")), num(meta.get("GPSLongitude"))
    if _valid_position(lat, lon):
        t.lat, t.lon = lat, lon
    else:
        shown = f"{lat}, {lon}" if lat is not None or lon is not None else "sin dato"
        t.errors.append(f"GPS no válido en la primera imagen ({shown}).")
    t.alt = _first(meta, "GPSAltitude", "RelativeAltitude")
    if t.alt is None:
        t.errors.append("Sin altitud (GPSAltitude/RelativeAltitude) en la primera imagen.")

    def angle(label: str, *keys: str) -> float | None:
        value = _first(meta, *keys)
        if value is None:
            t.warnings.append(f"Sin {label} en el EXIF: se envía 0.")
        return value

    pitch, roll, yaw = (angle("cabeceo (pitch)", "GimbalPitchDegree", "CameraPitch"),
                        angle("alabeo (roll)", "GimbalRollDegree", "CameraRoll"),
                        angle("guiñada (yaw)", "GimbalYawDegree", "FlightYawDegree"))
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
    t.distance_raw = _first(meta, "LRFTargetDistance", "MeasuredDistanceToBlade")
    if not in_range(t.distance_raw):
        why = f" (estado del láser: {status})" if status not in (None, "", "Normal") else ""
        shown = "sin dato" if t.distance_raw is None else f"{t.distance_raw:g} m"
        t.warnings.append(f"Distancia al aguijón {shown} no válida (debe ser mayor a 0 y hasta "
                          f"{DISTANCE_MAX_M:g} m){why}.")
    missing = missing_hermes_exif(meta) if check_hermes_exif else []
    if missing:
        t.warnings.append("Hermes rechazará la imagen: falta en el EXIF " + ", ".join(missing) + ".")
    return t


def drone_standard_model(t: Telemetry, distance: float) -> dict:
    """Cuerpo `droneStandardModel` (las claves exactas de la API v2 de Hermes)."""
    return {
        "measuredDistanceToBlade": distance,
        "gpsLatitude": t.lat,
        "gpsLongitude": t.lon,
        "gpsAltitude": t.alt,
        "pitch": t.pitch,
        "roll": t.roll,
        "yaw": t.yaw,
    }
