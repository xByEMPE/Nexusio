"""Origen «carpeta de fotos» de Single Stop: la carpeta solo tiene las fotos (`A|B|C\\<cara>\\*.JPG` y la
foto de identificación), sin Excel de la inspección ni archivos de Nexus App.

Cada foto aporta lo que llevaría su fila del Excel de la inspección, leído de sus metadatos con
exiftool y con la misma lectura que usa quien escribe ese Excel (`domain.telemetry.read_telemetry`):
GPS (latitud, longitud, altitud), inclinación, alabeo y rumbo de la cámara y la distancia del láser a
la pala (la real, sin sustituir: en Single Stop se vuela a 9–12 m; None si no hay o es 0). Un ángulo
que la foto no trae queda en None (no en 0). Sin metros a la raíz (`root_m` None), como en la carpeta
con Excel: la posición en la pala se estima con el recorrido del dron.

Solo sirven fotos que traigan GPS y la orientación de la cámara (XMP de DJI, como las del Matrice 4E):
si ninguna trae GPS o menos de la mitad trae inclinación y rumbo, la carpeta se rechaza. Otras etiquetas
(p. ej. `GimbalDegree` de las notas del fabricante del Zenmuse P1) no se leen: su significado no está
comprobado.

Dentro de cada cara las fotos se ordenan por la hora de captura (con fracciones de segundo si las
hay); los empates y las fotos sin hora, por `_sort_key` (número `image<N>` y nombre).
"""
from __future__ import annotations

import re
import threading
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Callable

from nexus_desktop.domain.exif import ExifTimeout, read_exif_batch
from nexus_desktop.domain.telemetry import (
    ALT_KEYS, PITCH_KEYS, ROLL_KEYS, YAW_KEYS, first_number, read_telemetry)
from nexus_desktop.domain.wtg_folder import BLADES, scan_wtg
from nexus_desktop.singlestop.excel_source import (
    _STANDARD_MSG, SourceError, _is_standard, _sample, _sort_key)
from nexus_desktop.singlestop.model import DIST_MEASURED, SOURCE_PHOTOS, Shot, SingleStopInspection

EXIFTOOL_MISSING = ("No se encontró exiftool, necesario para leer la posición y la orientación de cada "
                    "foto. Indica su ruta en la variable NEXUS_EXIFTOOL o agrégalo al PATH.")
NO_BLADE_PHOTOS = ("No se encontraron fotos de palas en la carpeta (carpetas A, B y C con LeadingEdge, "
                   "TrailingEdge, PressureSide y SuctionSide).")
NO_ORIENTATION = ("Las fotos de esta carpeta no sirven para reconstruir Single Stop solas: {n} de {total} fotos "
                  "no traen la orientación de la cámara (inclinación y rumbo) en sus metadatos{camera}. "
                  "Impórtala con «Importar de Nexus App…» o pon en la carpeta el Excel de datos de inspección.")
# Lo que hace la reconstrucción con una foto sin distancia: la interpola con las vecinas para situarla (una
# cara sin distancia en más de la mitad de las fotos no se une) y su GSD sale solo del EXIF (`compute_gsd`).
NO_DISTANCE = ("{n} foto(s) sin distancia del láser a la pala en sus metadatos: se sitúan con la de las fotos "
               "vecinas (una cara en la que falta en más de la mitad de las fotos no se podrá unir) y en ellas "
               "no se podrán medir tamaños, salvo que la propia foto traiga otra escala que la app sepa usar "
               "(distancia de enfoque, o la altura con la cámara mirando al suelo): {sample}.")
NO_GPS = ("Ninguna foto de la carpeta tiene posición GPS en sus metadatos: sin ella no se puede reconstruir "
          "la inspección Single Stop solo con la carpeta. Impórtala con «Importar de Nexus App…».")
_TIME = re.compile(r"(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?")
_EPOCH = datetime(1970, 1, 1)
# (fecha y hora, fracción de segundo aparte): la compuesta de exiftool primero; la hora UTC de DJI al final.
_TIME_KEYS = (("SubSecDateTimeOriginal", None), ("DateTimeOriginal", "SubSecTimeOriginal"),
              ("CreateDate", "SubSecTimeDigitized"), ("UTCAtExposure", None))


def capture_time(meta: dict | None) -> float | None:
    """Segundos (con fracción) de la hora de captura según los metadatos; None si no hay."""
    if not isinstance(meta, dict):
        return None
    for key, subsec_key in _TIME_KEYS:
        m = _TIME.search(str(meta.get(key) or ""))
        if not m:
            continue
        try:
            when = datetime(*(int(g) for g in m.groups()[:6]))
        except ValueError:
            continue
        fraction = m.group(7)
        if fraction is None and subsec_key is not None:
            extra = str(meta.get(subsec_key) or "").strip()
            fraction = extra if extra.isdigit() else None
        return (when - _EPOCH).total_seconds() + (float(f"0.{fraction}") if fraction else 0.0)
    return None


def _angle(meta: dict, value: float, keys: tuple[str, ...]) -> float | None:
    """El ángulo ya formateado si la foto lo trae; None si no (la lectura común pondría 0)."""
    return value if first_number(meta, *keys) is not None else None


def _shot(path: Path, blade: str, face: str, order: int, meta: dict | None) -> Shot:
    if not meta:
        return Shot(path=path, blade=blade, face=face, order=order, lat=None, lon=None, alt_m=None,
                    yaw_deg=None, pitch_deg=None, distance_m=None, distance_kind=None, root_m=None)
    t = read_telemetry(meta)
    dist = t.distance_raw if t.distance_raw is not None and t.distance_raw > 0 else None
    alt = t.alt if t.lat is not None else None    # sin posición válida tampoco vale su altitud
    return Shot(path=path, blade=blade, face=face, order=order, lat=t.lat, lon=t.lon, alt_m=alt,
                yaw_deg=_angle(meta, t.yaw, YAW_KEYS), pitch_deg=_angle(meta, t.pitch, PITCH_KEYS),
                distance_m=dist, distance_kind=DIST_MEASURED if dist is not None else None,
                root_m=None, roll_deg=_angle(meta, t.roll, ROLL_KEYS))


def read_photo_shots(folder: Path, exiftool: Path | None, reader: Callable[..., dict] = read_exif_batch,
                     cancel: threading.Event | None = None) -> tuple[list[Shot], dict]:
    """(fotos de pala ordenadas por cara, metadatos {ruta: dict|None}) sin comprobar si sirven para
    reconstruir: eso lo hace `load_photo_folder`. Errores: sin fotos de pala o sin exiftool."""
    folder = Path(folder)
    wtg = scan_wtg(folder)
    faces = [(blade, face, paths) for blade in BLADES for face, paths in wtg.blades.get(blade, {}).items()
             if paths]
    if not faces:
        raise SourceError(NO_BLADE_PHOTOS)
    if exiftool is None:
        raise SourceError(EXIFTOOL_MISSING)
    try:
        exif = reader([p for _b, _f, paths in faces for p in paths], exiftool, cancel=cancel)
    except FileNotFoundError:
        raise SourceError(EXIFTOOL_MISSING) from None
    except ExifTimeout as e:
        raise SourceError(str(e)) from None
    shots: list[Shot] = []
    for blade, face, paths in faces:
        times = {p: capture_time(exif.get(p)) for p in paths}
        ordered = sorted(paths, key=lambda p: (times[p] is None, times[p] or 0.0, _sort_key(p)))
        shots += [_shot(p, blade, face, order, exif.get(p)) for order, p in enumerate(ordered)]
    return shots, exif


def _altitude_reference(meta: dict | None) -> str:
    """«gps» si la altitud sale de GPSAltitude; «relativa» si de RelativeAltitude (sobre el despegue)."""
    return "gps" if first_number(meta or {}, ALT_KEYS[0]) is not None else "relativa"


def _one_altitude_reference(shots: list[Shot], exif: dict) -> list[str]:
    """En cada cara, si las altitudes vienen de referencias distintas (GPS y relativa al despegue), deja solo
    las de la referencia mayoritaria (empate: GPS) y quita las otras. Devuelve las fotos afectadas."""
    dropped: list[str] = []
    for key in dict.fromkeys((s.blade, s.face) for s in shots):
        with_alt = [s for s in shots if (s.blade, s.face) == key and s.alt_m is not None]
        refs = Counter(_altitude_reference(exif.get(s.path)) for s in with_alt)
        if len(refs) < 2:
            continue
        keep = "gps" if refs["gps"] >= refs["relativa"] else "relativa"
        for s in with_alt:
            if _altitude_reference(exif.get(s.path)) != keep:
                s.alt_m = None
                dropped.append(s.path.name)
    return dropped


def _camera_model(exif: dict) -> str | None:
    """El modelo de cámara más frecuente en los metadatos («ZenmuseP1», «M4E»…), o None."""
    models = Counter(str(m.get("Model")).strip() for m in exif.values()
                     if isinstance(m, dict) and str(m.get("Model") or "").strip())
    return models.most_common(1)[0][0] if models else None


def load_photo_folder(folder: Path, exiftool: Path | None, reader: Callable[..., dict] = read_exif_batch,
                      cancel: threading.Event | None = None) -> SingleStopInspection:
    """Inspección Single Stop con los metadatos de las fotos. `reader` como `read_exif_batch`.

    Se rechaza (SourceError) si ninguna foto trae GPS, si menos de la mitad trae la orientación de la
    cámara (inclinación y rumbo: sin ella no se sabe adónde miraba cada foto) o si parece Standard."""
    folder = Path(folder)
    shots, exif = read_photo_shots(folder, exiftool, reader, cancel)
    mixed_altitude = _one_altitude_reference(shots, exif)
    no_meta: list[str] = []
    no_gps: list[str] = []
    no_angles: list[str] = []
    no_dist: list[str] = []
    for shot in shots:
        name = shot.path.name
        if not exif.get(shot.path):
            no_meta.append(name)
            continue
        if shot.lat is None:
            no_gps.append(name)
        if shot.yaw_deg is None or shot.pitch_deg is None:
            no_angles.append(name)
        if shot.distance_m is None:
            no_dist.append(name)

    if all(s.lat is None for s in shots):
        raise SourceError(NO_GPS)
    without_orientation = len(no_meta) + len(no_angles)
    if (len(shots) - without_orientation) * 2 < len(shots):
        model = _camera_model(exif)
        raise SourceError(NO_ORIENTATION.format(
            n=without_orientation, total=len(shots), camera=f" (cámara: {model})" if model else ""))
    if _is_standard(shots):
        raise SourceError(_STANDARD_MSG)

    warnings = []
    if no_meta:
        warnings.append(f"{len(no_meta)} foto(s) sin metadatos legibles (se cargan sin posición ni "
                        f"orientación): {_sample(no_meta)}.")
    if no_gps:
        warnings.append(f"{len(no_gps)} foto(s) sin posición GPS en sus metadatos: {_sample(no_gps)}.")
    if no_angles:
        warnings.append(f"{len(no_angles)} foto(s) sin rumbo o inclinación de la cámara en sus metadatos "
                        f"(se interpolan con las vecinas): {_sample(no_angles)}.")
    if mixed_altitude:
        warnings.append(f"{len(mixed_altitude)} foto(s) con la altitud en otra referencia que el resto de su cara "
                        f"(GPS frente a relativa al despegue): se cargan sin altitud: {_sample(mixed_altitude)}.")
    if no_dist:
        warnings.append(NO_DISTANCE.format(n=len(no_dist), sample=_sample(no_dist)))
    return SingleStopInspection(folder=folder, source=SOURCE_PHOTOS, turbine=folder.name,
                                blade_length_m=None, shots=shots, warnings=warnings)
