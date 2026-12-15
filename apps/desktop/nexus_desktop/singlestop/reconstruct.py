"""Reconstrucción Single Stop: todas las caras -> `SectionResult` y `{nombre}_reconstruction.json`.

Por cara (fotos en `order`, sin las excluidas):
1. Se cargan sin girar y se reducen como en Standard (`resize_for_processing`).
   La posición del dron es la del GPS del EXIF de cada foto (`positioned_shots`); la del Excel o
   del JSON de la app solo se usa si las fotos no la traen.
2. La posición de cada foto en la tira sale de la geometría del vuelo (`geometry.photo_layout`,
   con la focal en píxeles de la foto REDUCIDA); cada foto se gira lo que pide el eje de la pala
   visto con su propia cámara (punta arriba). La máscara del modelo se calcula sobre la foto ya
   girada (reconoce la pala vertical) y `stitch.stitch_face` une como Standard: foto entera,
   alineación lateral con la pala, fusión con rampas.
3. La calibración sale de los metros a la raíz de cada foto (`geometry.fit_calibration`); si la
   raíz o la punta caen fuera de la tira se añaden filas negras hasta incluirlas.
4. La tira se guarda como en Standard (`strip_path`, `clamp_strip`, `write_jpeg`).

Coordenadas, igual que en Standard: `chord` está en píxeles de la tira sin reducir por
`clamp_strip` (`scale_to_strip` = factor aplicado; verificación lo multiplica) y `calibration`
en píxeles de la tira GUARDADA. Las fotos originales solo se leen.
"""
from __future__ import annotations

import json
import logging
import math
import os
import threading
from dataclasses import replace
from pathlib import Path

import cv2
import numpy as np

from nexus_desktop.domain.exif import num, read_exif_batch
from nexus_desktop.domain.gsd import compute_gsd
from nexus_desktop.domain.gsd_fill import ESTIMATED_CONFIDENCE, ESTIMATED_SOURCE
from nexus_desktop.domain.marking import ROOT_TO_TIP_FACES   # LE/TE raíz→punta; PS/SS al revés
from nexus_desktop.domain.reconstruction import (
    EXIF_SHARE,
    MAX_STRIP_SIDE,
    PhotoResult,
    Progress,
    SectionResult,
    clamp_strip,
    load_image,
    strip_path,
    to_uint8,
    write_jpeg,
)
from nexus_desktop.singlestop.geometry import (
    EARTH_RADIUS_M,
    ZERO_GPS_DEG,
    NoGeometry,
    fit_calibration,
    focal_px,
    photo_layout,
    root_distances_from_path,
    shot_gsd_mm_px,
    turning_photos,
)
from nexus_desktop.singlestop.model import (
    DIST_PLANNED, METHOD_SINGLE_STOP, SOURCE_EXCEL, Shot, SingleStopInspection,
)
from nexus_desktop.singlestop.stitch import mask_in_photo, pad_rows, rotate_image, stitch_face
from nexus_desktop.vision.stitcher import resize_for_processing

log = logging.getLogger(__name__)

FULL_FRAME_DIAGONAL_MM = 43.2666      # FocalLengthIn35mmFormat se define por la diagonal del formato 35 mm
P1_SENSOR_WIDTH_MM = 35.9             # cámara P1 sin FocalLengthIn35mmFormat en el EXIF
SCALE_TOLERANCE = 2.0                 # escala de la calibración frente a la de la geometría: más, no fiable
TURNING_DEG = 25.0                    # rumbo de una foto frente al de la cara: más, el dron giraba
GPS_MISMATCH_M = 20.0                 # posición del Excel/app frente a la del EXIF: más, se avisa

NO_MODEL_WARNING = ("Aviso: no se encontró el modelo de segmentación (blade_unet_512.onnx); "
                    "las fotos se colocan solo con los datos del vuelo, sin alinearlas con la pala.")
NO_POSITION = "No se pudo unir {code}: las fotos no traen posición suficiente."
EXCEL_ROOT_WARNING = "Posición en la pala estimada con el recorrido del dron (sin dato de la app)."
TOO_FEW = "No se pudo unir {code}: hacen falta al menos 2 fotos legibles en la tira y hay {n}."
NO_SENSOR = ("No se pudo unir {code}: el EXIF de las fotos no trae la focal ni el tamaño del sensor "
             "de la cámara.")
INCONSISTENT = ("No se pudo unir {code}: las posiciones de las fotos no son coherentes (la tira mediría "
                "{extent} px, más que el límite de {limit}).")
BAD_SCALE = ("No se pudo unir {code}: la escala de los metros a la raíz ({fit} mm/px) no cuadra con la de "
             "la geometría del vuelo ({geo} mm/px).")
TOO_TALL = ("No se pudo unir {code}: con la raíz y la punta la tira mediría {rows} filas, más que el "
            "límite de {limit}.")
FAILED = ("No se pudo unir {code}: no hay memoria suficiente o falló el procesado de las imágenes "
          "({error}).")
EXIF_UNREAD = ("Atención: exiftool no pudo leer {n} de {total} fotos de {code}; sin sus metadatos el GSD "
               "sale de la distancia del vuelo.")
UNREADABLE = "No se pudo leer {name}; se omite de la tira de {code}."
DOUBTFUL = "Foto dudosa en {code}: {name} ({reason})."
PLANNED = "{n} {noun} de {code} sin distancia medida: se usa la del plan de vuelo."
GPS_MISMATCH = ("Atención: las coordenadas {origin} no coinciden con las del GPS de las fotos ({n} de {total} "
                "fotos a más de {limit} m, hasta {worst}); se usan las de las fotos.")
TURNING = ("Fotos de {code} tomadas mientras el dron giraba: {names}; puede excluirlas en resultados.")
ROOT_ABOVE = ("Atención: en {code} la raíz queda por encima de la punta en la tira; revisa los metros "
              "a la raíz de las fotos.")


class _Cancelled(Exception):
    pass


def _exif_position(meta: dict | None) -> tuple[float, float, float] | None:
    """(latitud, longitud, altitud) del GPS del EXIF, o None si falta algo o está a cero."""
    if not meta:
        return None
    lat, lon, alt = num(meta.get("GPSLatitude")), num(meta.get("GPSLongitude")), num(meta.get("GPSAltitude"))
    if lat is None or lon is None or alt is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return None
    if abs(lat) < ZERO_GPS_DEG and abs(lon) < ZERO_GPS_DEG:
        return None
    return lat, lon, alt


def positioned_shots(shots: list[Shot], exif: dict[Path, dict | None]) -> list[Shot]:
    """Copias de las fotos de una cara con la posición del GPS de su propio EXIF.

    Solo si al menos la mitad de la cara lo trae (las que no, quedan sin posición y la geometría
    las interpola entre sus vecinas); si no, las fotos tal cual (posición del Excel o de la app).
    Nunca se mezclan los dos orígenes en una cara: pueden estar desplazados entre sí. Las fotos
    de la inspección no se modifican.
    """
    found = [_exif_position(exif.get(s.path)) for s in shots]
    if not shots or sum(p is not None for p in found) * 2 < len(shots):
        return list(shots)
    return [replace(s, lat=p[0], lon=p[1], alt_m=p[2]) if p else replace(s, lat=None, lon=None, alt_m=None)
            for s, p in zip(shots, found)]


def _gps_mismatch(shots: list[Shot], exif: dict[Path, dict | None]) -> tuple[int, int, float]:
    """(fotos a más de GPS_MISMATCH_M, fotos comparables, peor distancia horizontal en m)."""
    over, total, worst = 0, 0, 0.0
    for s in shots:
        p = _exif_position(exif.get(s.path))
        if p is None or s.lat is None or s.lon is None:
            continue
        north = math.radians(p[0] - s.lat) * EARTH_RADIUS_M
        east = math.radians(p[1] - s.lon) * math.cos(math.radians(p[0])) * EARTH_RADIUS_M
        d = math.hypot(north, east)
        total += 1
        worst = max(worst, d)
        over += d > GPS_MISMATCH_M
    return over, total, worst


def _turbine_name(inspection: SingleStopInspection) -> str:
    """Nombre de la turbina en los archivos: el de la carpeta sin espacios (como `wtg_name`)."""
    return inspection.folder.name.replace(" ", "")


def _decimal(value: float) -> str:
    return f"{value:.2f}".replace(".", ",")


def _distance(metres: float) -> str:
    """Distancia legible: «850 m» o, desde 10 km, «611 km»."""
    return f"{metres:.0f} m" if metres < 10_000 else f"{metres / 1000:.0f} km"


def sensor_width_mm(focal_mm: float, focal_35mm: float, width_px: float, height_px: float) -> float:
    """Ancho del sensor: la focal equivalente da la diagonal; el ancho sale del formato de la foto."""
    diagonal = focal_mm * FULL_FRAME_DIAGONAL_MM / focal_35mm
    return diagonal * width_px / math.hypot(width_px, height_px)


def _camera(metas: list[dict | None], fallback_size: tuple[int, int]) -> tuple[float, float] | None:
    """(focal mm, ancho del sensor mm) del EXIF de la primera foto legible que trae la focal.

    `fallback_size` (ancho, alto en px de la foto original) se usa si el EXIF no trae el tamaño.
    """
    for meta in metas:
        if not meta:
            continue
        focal = num(meta.get("FocalLength"))
        if not focal or focal <= 0:
            continue
        f35 = num(meta.get("FocalLengthIn35mmFormat"))
        if f35 and f35 > 0:
            w = num(meta.get("ImageWidth")) or num(meta.get("ExifImageWidth"))
            h = num(meta.get("ImageHeight")) or num(meta.get("ExifImageHeight"))
            if not (w and h and w > 0 and h > 0):
                w, h = fallback_size
            return focal, sensor_width_mm(focal, f35, w, h)
        if "p1" in str(meta.get("Model") or "").lower():
            return focal, P1_SENSOR_WIDTH_MM
        return None
    return None


def reconstruct_single_stop(inspection: SingleStopInspection, blade_length_m: float, segmenter, exiftool: Path,
                            out_dir: Path, progress: Progress, cancel: threading.Event,
                            fine: bool = True, only: tuple[str, str] | None = None,
                            excluded: frozenset[Path] = frozenset(),
                            exif_reader=read_exif_batch) -> list[SectionResult]:
    """Une las tiras de todas las caras (o solo `only`) y devuelve sus resultados.

    Con `cancel` activado devuelve lo terminado hasta ese momento. `excluded`: fotos que no
    entran en la tira (siguen en `SectionResult.photos`). `fine` («ajuste fino» en Resultados):
    alinear cada foto de lado con los bordes de la pala que da el modelo; sin él, o sin modelo,
    las fotos quedan donde las ponen los datos del vuelo. Las caras sin geometría o con menos de
    2 fotos legibles se omiten con aviso por `progress`. El resumen JSON se escribe solo cuando
    se procesan todas las caras (`only is None`).
    """
    out_dir = Path(out_dir)
    name = _turbine_name(inspection)
    faces = inspection.faces()
    if only is not None:
        faces = [f for f in faces if f == tuple(only)]
    results: list[SectionResult] = []
    if cancel.is_set():
        progress("Procesamiento cancelado antes de empezar.", 0.0)
        return results
    if segmenter is None:
        progress(NO_MODEL_WARNING, 0.0)

    # 1. EXIF de las fotos de cada cara (también las excluidas: todas llevan GSD)
    exif: dict[Path, dict | None] = {}
    for i, (blade, face) in enumerate(faces):
        if cancel.is_set():
            progress("Procesamiento cancelado.", EXIF_SHARE * i / len(faces))
            return results
        progress(f"Leyendo metadatos de la pala {blade}, cara {face}…", EXIF_SHARE * i / len(faces))
        exif.update(exif_reader([s.path for s in inspection.face(blade, face)], exiftool, cancel=cancel))
    over, total, worst = _gps_mismatch([s for f in faces for s in inspection.face(*f)], exif)
    gps_notes: dict[tuple[str, str], tuple[str, ...]] = {}
    if over:
        origin = "del Excel" if inspection.source == SOURCE_EXCEL else "de Nexus App"
        message = GPS_MISMATCH.format(origin=origin, n=over, total=total, limit=f"{GPS_MISMATCH_M:g}",
                                      worst=_distance(worst))
        log.warning(message)
        progress(message, EXIF_SHARE)
        # se avisa una vez en el proceso y queda en cada cara con fotos desplazadas
        gps_notes = {f: (message,) for f in faces if _gps_mismatch(inspection.face(*f), exif)[0]}

    # 2. Caras
    for i, (blade, face) in enumerate(faces):
        start = EXIF_SHARE + (1 - EXIF_SHARE) * i / len(faces)
        span = (1 - EXIF_SHARE) / len(faces)
        if cancel.is_set():
            break
        progress(f"Procesando pala {blade}, cara {face}…", start)
        try:
            result = _face(blade, face, inspection.face(blade, face), exif, blade_length_m, segmenter,
                           out_dir, name, lambda m, f: progress(m, start + span * f), cancel, fine, excluded,
                           notes=gps_notes.get((blade, face), ()))
        except _Cancelled:
            break
        except (MemoryError, cv2.error) as exc:   # último recurso: se pierde esta cara, no el proceso
            error = (str(exc).strip().splitlines() or [type(exc).__name__])[-1][:200]
            message = FAILED.format(code=f"{blade}/{face}", error=error)
            log.warning(message)
            progress(message, start + span)
            result = None
        if result is not None:
            results.append(result)
            progress(f"Tira guardada: {result.strip_path.name} ({result.width_px}x{result.height_px} px)",
                     start + span)
        else:
            progress(f"Sección {blade}/{face} sin tira.", start + span)

    if only is None:
        _write_summary(out_dir / f"{name}_reconstruction.json", blade_length_m, results)
    if cancel.is_set() and len(results) < len(faces):
        progress(f"Procesamiento cancelado: {len(results)} de {len(faces)} secciones terminadas.",
                 EXIF_SHARE + (1 - EXIF_SHARE) * len(results) / len(faces))
    else:
        progress(f"Procesamiento terminado: {len(results)} de {len(faces)} tiras.", 1.0)
    return results


def _face(blade: str, face: str, shots: list[Shot], exif: dict[Path, dict | None],
          blade_length_m: float, segmenter, out_dir: Path, name: str, progress: Progress,
          cancel: threading.Event, fine: bool, excluded: frozenset[Path],
          notes: tuple[str, ...] = ()) -> SectionResult | None:
    """Une una cara. `notes`: avisos ya dados en el proceso que también deben quedar en la cara."""
    code = f"{blade}/{face}"
    root_to_tip = face in ROOT_TO_TIP_FACES
    warnings: list[str] = list(notes)

    def warn(message: str, fraction: float) -> None:
        log.warning(message)
        progress(message, fraction)
        warnings.append(message)

    def skip(message: str) -> None:
        log.warning(message)
        progress(message, 1.0)
        return None

    # avisos de los datos de la cara
    for shot in shots:
        if shot.doubtful:
            warn(DOUBTFUL.format(code=code, name=shot.path.name, reason=shot.doubtful.rstrip(".")), 0.0)
    planned = sum(1 for s in shots if s.distance_kind == DIST_PLANNED)
    if planned:
        warn(PLANNED.format(n=planned, noun="foto" if planned == 1 else "fotos", code=code), 0.0)
    unread = sum(1 for s in shots if exif.get(s.path) is None)
    if unread:
        warn(EXIF_UNREAD.format(n=unread, total=len(shots), code=code), 0.0)

    # posición del dron: la del GPS de cada foto si la trae (las fotos de la inspección no cambian)
    located = positioned_shots(shots, exif)

    # metros a la raíz: los de la app o, si faltan (carpeta con Excel), por el recorrido del dron
    roots = [s.root_m for s in shots]
    if any(r is None for r in roots):
        try:
            estimated = root_distances_from_path(located, blade_length_m, root_to_tip)
        except NoGeometry:
            return skip(NO_POSITION.format(code=code))
        roots = [e if r is None else r for r, e in zip(roots, estimated)]
        warn(EXCEL_ROOT_WARNING, 0.0)

    # fotos de la tira, reducidas
    in_strip = [i for i, s in enumerate(shots) if s.path not in excluded]
    images: list[np.ndarray] = []
    used: list[int] = []                     # índice en `shots` de cada foto cargada
    widths: dict[Path, int] = {}             # ancho de la foto original
    first_size: tuple[int, int] | None = None   # (ancho, alto) de la primera foto original cargada
    for n, idx in enumerate(in_strip):
        if cancel.is_set():
            raise _Cancelled
        path = shots[idx].path
        progress(f"  {face}: foto {n + 1} de {len(in_strip)} ({path.name})", 0.8 * n / len(in_strip))
        img = load_image(path)
        if img is None:
            warn(UNREADABLE.format(name=path.name, code=code), 0.8 * n / len(in_strip))
            continue
        widths[path] = img.shape[1]
        first_size = first_size or (img.shape[1], img.shape[0])
        small = resize_for_processing(img)
        del img                              # la foto completa no sigue en memoria durante la unión
        images.append(small)
        used.append(idx)
    if len(images) < 2:
        return skip(TOO_FEW.format(code=code, n=len(images)))
    if cancel.is_set():
        raise _Cancelled
    camera = _camera([exif.get(s.path) for s in shots], first_size)
    if camera is None:
        return skip(NO_SENSOR.format(code=code))
    focal_mm, sensor_mm = camera

    # posición y giro de cada foto
    f_px = focal_px(images[0].shape[1], focal_mm, sensor_mm)
    try:
        layout = photo_layout([located[i] for i in used], f_px, root_to_tip)
    except NoGeometry:
        return skip(NO_POSITION.format(code=code))
    offsets = layout.offsets
    turning = turning_photos(layout, TURNING_DEG)
    if turning:
        warn(TURNING.format(code=code, names=", ".join(shots[used[i]].path.name for i in turning)), 0.8)
    extent = float(np.ptp(offsets, axis=0).max())
    if extent > MAX_STRIP_SIDE:   # una posición errónea no debe pedir un lienzo gigante
        return skip(INCONSISTENT.format(code=code, extent=int(extent), limit=MAX_STRIP_SIDE))
    # máscara de la pala: el modelo la reconoce vertical, así que se calcula sobre la foto ya girada
    masks: list[np.ndarray | None] | None = None
    if segmenter is not None and fine:
        masks = []
        for n, (small, angle) in enumerate(zip(images, layout.photo_angles)):
            if cancel.is_set():
                raise _Cancelled
            progress(f"  {face}: pala en la foto {n + 1} de {len(images)}", 0.8 + 0.05 * n / len(images))
            turned, valid = rotate_image(small, angle)
            predicted = np.where(valid > 0, segmenter.predict(turned), 0).astype(np.uint8)
            masks.append(mask_in_photo(predicted, angle, small.shape))
    progress(f"  {face}: uniendo {len(images)} fotos…", 0.85)
    strip = stitch_face(images, offsets, layout.angle_deg, masks, fine=fine, photo_angles=layout.photo_angles)
    for message in strip.warnings:
        warn(f"{code}: {message}.", 0.85)

    # calibración por los metros a la raíz; filas negras si la raíz o la punta quedan fuera
    try:
        root_row, tip_row, mm_per_px = fit_calibration([y for _x, y in strip.centers],
                                                       [roots[i] for i in used], blade_length_m)
    except NoGeometry:
        return skip(NO_POSITION.format(code=code))
    distances = [shots[i].distance_m for i in used if shots[i].distance_m is not None and shots[i].distance_m > 0]
    if distances:   # metros a la raíz casi iguales en toda la cara: la recta no significa nada
        geometric = 1000.0 * float(np.median(distances)) / f_px
        if not 1 / SCALE_TOLERANCE <= mm_per_px / geometric <= SCALE_TOLERANCE:
            return skip(BAD_SCALE.format(code=code, fit=_decimal(mm_per_px), geo=_decimal(geometric)))
    h = strip.image.shape[0]
    top = max(0, math.ceil(-min(root_row, tip_row)))
    bottom = max(0, math.ceil(max(root_row, tip_row) - (h - 1)))
    if h + top + bottom > MAX_STRIP_SIDE:
        return skip(TOO_TALL.format(code=code, rows=h + top + bottom, limit=MAX_STRIP_SIDE))
    if top or bottom:
        strip = pad_rows(strip, top, bottom)
        root_row, tip_row = root_row + top, tip_row + top

    image, factor = clamp_strip(to_uint8(strip.image))
    out = strip_path(out_dir, name, blade, face)
    write_jpeg(out, image)
    height, width = image.shape[:2]
    last = max(0, height - 1)
    tip_px = min(max(int(round(tip_row * factor)), 0), last)
    root_px = min(max(int(round(root_row * factor)), 0), last)
    calibration = {"tip_row_px": tip_px, "root_row_px": root_px, "blade_length_m": blade_length_m,
                   "mm_per_px": mm_per_px / factor, "root_at_top": root_px < tip_px}
    if root_px < tip_px:
        warn(ROOT_ABOVE.format(code=code), 0.9)

    x_mid = float(np.median([x for x, _y in strip.centers]))
    chord = {
        "photos": [shots[i].path.name for i in used],   # foto de cada image_centers[k]
        "image_centers": [{"index": k, "center_x_global": float(x), "center_y_global": float(y)}
                          for k, (x, y) in enumerate(strip.centers)],
        "scale_to_strip": factor,
        "chord_start_tip": {"x": x_mid, "y": float(tip_row)},
        "chord_end_root": {"x": x_mid, "y": float(root_row)},
    }

    photos = _photo_results(shots, roots, exif, widths, focal_mm, sensor_mm, blade_length_m)
    progress(f"  {face}: tira de {width}x{height} px", 1.0)
    return SectionResult(blade=blade, face=face, strip_path=out, width_px=width, height_px=height,
                         calibration=calibration, photos=photos,
                         direction="root_to_tip" if root_to_tip else "tip_to_root",
                         chord=chord, warnings=warnings)


def _photo_results(shots: list[Shot], roots: list[float | None], exif: dict[Path, dict | None],
                   widths: dict[Path, int], focal_mm: float, sensor_mm: float,
                   blade_length_m: float) -> list[PhotoResult]:
    """Radio y GSD de todas las fotos de la cara (también las excluidas de la tira).

    GSD: el del EXIF (`compute_gsd`, p. ej. láser) si da valor; si no, el de la distancia del
    vuelo (estimado, confianza baja); sin distancia, sin GSD. Siempre con el ancho de la foto
    original.
    """
    fallback_width = next(iter(widths.values()), 0)
    photos = []
    for shot, root in zip(shots, roots):
        meta = exif.get(shot.path) or {}
        width = int(widths.get(shot.path) or num(meta.get("ImageWidth")) or num(meta.get("ExifImageWidth"))
                    or fallback_width)
        radius = None if root is None else min(max(float(root), 0.0), blade_length_m)
        measured = compute_gsd(meta, width) if meta else None
        if measured is not None:
            photos.append(PhotoResult(path=shot.path, radius_m=radius, gsd_mm_px=measured.mm_px,
                                      gsd_source=measured.source, gsd_confidence=measured.confidence))
        elif shot.distance_m is not None and shot.distance_m > 0 and width > 0:
            photos.append(PhotoResult(path=shot.path, radius_m=radius,
                                      gsd_mm_px=shot_gsd_mm_px(shot.distance_m, focal_mm, sensor_mm, width),
                                      gsd_source=ESTIMATED_SOURCE, gsd_confidence=ESTIMATED_CONFIDENCE,
                                      gsd_estimated=True))
        else:
            photos.append(PhotoResult(path=shot.path, radius_m=radius, gsd_mm_px=None))
    return photos


def _write_summary(path: Path, blade_length_m: float, results: list[SectionResult]) -> None:
    """Mismo formato que `reconstruction._write_summary`, más `"method": "single_stop"`."""
    data = {
        "version": 1,
        "method": METHOD_SINGLE_STOP,
        "blade_length_m": blade_length_m,
        "sections": [{
            "blade": r.blade, "face": r.face, "strip": r.strip_path.name,
            "width_px": r.width_px, "height_px": r.height_px, "calibration": r.calibration,
            "direction": r.direction, "chord": r.chord, "warnings": r.warnings,
            "photos": [{"file": p.path.name, "radius_m": p.radius_m, "gsd_mm_px": p.gsd_mm_px,
                        "gsd_source": p.gsd_source, "gsd_confidence": p.gsd_confidence,
                        "gsd_estimated": p.gsd_estimated} for p in r.photos],
        } for r in results],
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)
