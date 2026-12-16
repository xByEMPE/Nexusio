"""Origen «carpeta con Excel» de Single Stop: fotos de la carpeta + filas del Excel de datos de inspección -> Shot."""
from __future__ import annotations

import math
import re
from pathlib import Path

import numpy as np

from openpyxl import load_workbook

from nexus_desktop.domain.reconstruction import FACE_FILE_NAMES
from nexus_desktop.domain.wtg_folder import BLADES, scan_wtg
from nexus_desktop.singlestop.geometry import NoGeometry, enu
from nexus_desktop.singlestop.model import DIST_MEASURED, SOURCE_EXCEL, Shot, SingleStopInspection

SHEET = "Drone Inspection Data - GPS"
HEADERS = ("InspectionId", "TurbineName", "BladePosition", "BladeSide", "ImageFilePath", "GpsLatitude",
           "GpsLongitude", "GpsAltitude", "Pitch", "Roll", "Yaw", "SequenceDirection", "MeasuredDistanceToBlade")
SIDE_CODES = {v: k for k, v in FACE_FILE_NAMES.items()}  # LeadingEdge -> LE…
_IMAGE_NUM = re.compile(r"image(\d+)")
VERTICAL_RATIO = 0.9     # cambio de altitud / recorrido 3D a partir del cual una cara es vertical
MIN_FACE_PHOTOS = 3
_STANDARD_MSG = ("Esta carpeta parece una inspección Standard (las tres palas se fotografiaron en vertical). "
                 "Cambia el método a «Standard».")


class SourceError(Exception):
    """Mensaje en español para la interfaz."""


def _is_inspection_excel(path: Path) -> bool:
    """¿Tiene la hoja de datos de inspección y las 13 columnas?"""
    try:
        wb = load_workbook(path, read_only=True, data_only=True)
    except Exception:
        return False
    try:
        if SHEET not in wb.sheetnames:
            return False
        header = next(wb[SHEET].iter_rows(values_only=True), None)
        return header is not None and tuple(header[:len(HEADERS)]) == HEADERS
    except Exception:
        return False
    finally:
        wb.close()


def _candidates(folder: Path) -> list[Path]:
    return sorted(p for p in Path(folder).glob("*.xlsx")
                  if p.is_file() and not p.name.startswith("~$") and _is_inspection_excel(p))


def has_inspection_excel(folder: Path) -> bool:
    """¿Hay algún .xlsx de inspección en la raíz? (si hay varios, `load_excel_folder` lo explica)."""
    return bool(_candidates(folder))


def find_excel(folder: Path) -> Path | None:
    """Único .xlsx de la raíz con la hoja y las 13 columnas (None si no hay o hay varios)."""
    found = _candidates(folder)
    return found[0] if len(found) == 1 else None


def read_rows(path: Path) -> list[tuple]:
    """Filas de datos del libro (valida hoja y cabeceras); siempre cierra el libro."""
    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        ws = wb[SHEET] if SHEET in wb.sheetnames else wb.active
        it = ws.iter_rows(values_only=True)
        header = next(it, None)
        if header is None or tuple(header[:len(HEADERS)]) != HEADERS:
            raise SourceError(f"El Excel {Path(path).name} no tiene las cabeceras esperadas.")
        return [tuple(r[:len(HEADERS)]) for r in it if r and any(c is not None for c in r)]
    finally:
        wb.close()


def _sort_key(path: Path):
    m = _IMAGE_NUM.search(path.name)
    return (0, int(m.group(1)), path.name.lower()) if m else (1, 0, path.name.lower())


def _num(v) -> float | None:
    """Número de una celda; None si está vacía, no es un número o no es finito («nan», «inf»)."""
    try:
        x = None if v is None or v == "" else float(v)
    except (TypeError, ValueError):
        return None
    return x if x is not None and math.isfinite(x) else None


def _sample(names: list[str]) -> str:
    return ", ".join(names[:3]) + ("…" if len(names) > 3 else "")


def _face_path(shots: list[Shot], blade: str, face: str):
    """(coordenadas ENU, recorrido 3D) de una cara con >= 3 fotos ubicables; None si no se puede."""
    face_shots = sorted((s for s in shots if s.blade == blade and s.face == face), key=lambda s: s.order)
    if len(face_shots) < MIN_FACE_PHOTOS:
        return None
    try:
        c = enu(face_shots)
    except NoGeometry:
        return None
    return c, float(np.linalg.norm(np.diff(c, axis=0), axis=1).sum())


def _is_standard(shots: list[Shot]) -> bool:
    """Las tres palas verticales (mayoría de caras con >= 3 fotos, cambio de altitud > 90 % del recorrido)."""
    for blade in BLADES:
        votes = []
        for face in sorted({s.face for s in shots if s.blade == blade}):
            fp = _face_path(shots, blade, face)
            if fp is None:
                continue
            c, path = fp
            votes.append(path > 0 and abs(c[-1, 2] - c[0, 2]) > VERTICAL_RATIO * path)
        if not votes or sum(votes) * 2 <= len(votes):
            return False
    return True


def has_geometry(shots: list[Shot]) -> bool:
    """¿Hay al menos una cara con >= 3 fotos ubicables y algún desplazamiento? Sin eso `_is_standard` no
    distingue nada (p. ej. un Excel sin GPS o con la misma posición en todas las filas)."""
    return any((fp := _face_path(shots, blade, face)) is not None and fp[1] > 0
               for blade, face in {(s.blade, s.face) for s in shots})


def load_excel_folder(folder: Path) -> SingleStopInspection:
    folder = Path(folder)
    excels = _candidates(folder)
    if not excels:
        raise SourceError("No se encontró el Excel de datos de inspección en la carpeta "
                          "(un único .xlsx con la hoja y las columnas esperadas).")
    if len(excels) > 1:
        raise SourceError("Hay más de un Excel de inspección en la carpeta: "
                          + ", ".join(p.name for p in excels) + ". Deja solo uno.")
    rows = read_rows(excels[0])
    shots, warnings = excel_shots(folder, rows)

    if _is_standard(shots):
        raise SourceError(_STANDARD_MSG)

    turbine = next((str(r[1]).strip() for r in rows if r[1] not in (None, "") and str(r[1]).strip()), folder.name)
    return SingleStopInspection(folder=folder, source=SOURCE_EXCEL, turbine=turbine,
                                blade_length_m=None, shots=shots, warnings=warnings)


def excel_shots(folder: Path, rows: list[tuple]) -> tuple[list[Shot], list[str]]:
    """(Shot de cada foto de la carpeta con su fila del Excel, avisos). Sin decidir el método: eso lo hace
    quien llama (`load_excel_folder` rechaza lo que parece Standard). SourceError si ninguna foto casa."""
    folder = Path(folder)
    by_name: dict[str, list[tuple]] = {}
    for r in rows:
        by_name.setdefault(Path(str(r[4]).replace("\\", "/")).name.lower(), []).append(r)

    wtg = scan_wtg(folder)
    row_index = {id(r): i for i, r in enumerate(rows)}
    shots: list[Shot] = []
    no_row: list[str] = []
    used: set[int] = set()
    for blade in BLADES:
        for face, paths in wtg.blades.get(blade, {}).items():
            matched = []
            for p in sorted(paths, key=_sort_key):
                cands = by_name.get(p.name.lower())
                if not cands:
                    no_row.append(p.name)
                    continue
                r = next((c for c in cands if c[2] == blade and SIDE_CODES.get(c[3]) == face), cands[0])
                used.add(id(r))
                matched.append((p, r))
            if not all(_IMAGE_NUM.search(p.name) for p, _ in matched):
                # Nombres sin número `image<N>` (fotos de campo): el orden de captura es el de las filas
                # (el Excel que escribe el importador va en orden de captura dentro de cada cara).
                matched.sort(key=lambda pr: row_index[id(pr[1])])
            for order, (p, r) in enumerate(matched):
                dist = _num(r[12])
                shots.append(Shot(path=p, blade=blade, face=face, order=order,
                                  lat=_num(r[5]), lon=_num(r[6]), alt_m=_num(r[7]),
                                  yaw_deg=_num(r[10]), pitch_deg=_num(r[8]),
                                  distance_m=dist, distance_kind=DIST_MEASURED if dist is not None else None,
                                  root_m=None, roll_deg=_num(r[9])))
    if not shots:
        raise SourceError("Ninguna foto de la carpeta coincide con las filas del Excel.")

    warnings = []
    if no_row:
        warnings.append(f"{len(no_row)} foto(s) sin fila en el Excel (se omiten): {_sample(no_row)}.")
    no_photo = [Path(str(r[4]).replace("\\", "/")).name for r in rows if id(r) not in used]
    if no_photo:
        warnings.append(f"{len(no_photo)} fila(s) del Excel sin foto en la carpeta: {_sample(no_photo)}.")
    return shots, warnings
