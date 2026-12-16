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

from nexus_desktop.domain.exif import num
# La lectura de los metadatos es común con el origen «carpeta de fotos» de Single Stop.
from nexus_desktop.domain.telemetry import (  # noqa: F401  (se reexportan)
    DISTANCE_MAX_M, DISTANCE_MIN_M, Telemetry, in_range, read_telemetry)

DEFAULT_DISTANCE_M = 4.5  # solo si el usuario pide expresamente sustituir (nunca en Single Stop)
# Single Stop fotografía desde más lejos (9-12 m reales): en su subida vale 0 < d <= 30 m y nada se sustituye.
SINGLE_STOP_DISTANCE_MAX_M = 30.0
HERMES_EXIF_FIELDS = ("Date", "FNumber", "FocalLengthIn35mmFormat")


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


def from_exif(meta: dict | None, check_hermes_exif: bool = True,
              max_distance: float = DISTANCE_MAX_M) -> Telemetry:
    """Telemetría de una imagen. `meta` None/vacío (exiftool no pudo leerla) => error.
    La lectura es `domain.telemetry.read_telemetry`; aquí solo se añade la comprobación de Hermes.
    `max_distance`: tope de la distancia válida (7 m; `SINGLE_STOP_DISTANCE_MAX_M` en Single Stop)."""
    t = read_telemetry(meta, max_distance)
    if not meta:
        return t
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
