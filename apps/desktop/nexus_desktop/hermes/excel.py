"""Excel `{WTG}_inspection_data.xlsx` con el formato de datos de inspección de Hermes (módulo sin Tk).

Formato (confirmado contra un ejemplo real): una hoja «Drone Inspection Data - GPS»; una fila por
imagen; columnas, en este orden exacto: InspectionId, TurbineName, BladePosition, BladeSide,
ImageFilePath, GpsLatitude, GpsLongitude, GpsAltitude, Pitch, Roll, Yaw, SequenceDirection,
MeasuredDistanceToBlade. InspectionId y TurbineName van como texto; BladePosition A/B/C; BladeSide
con nombre largo (LeadingEdge…); ImageFilePath relativo con barras («A/LeadingEdge/DJI_….JPG»);
GPS, ángulos y distancia numéricos; SequenceDirection RootToTip para LE/TE y TipToRoot para PS/SS.
Sin estilos ni formatos especiales. Orden: pala A/B/C, lado LE/TE/PS/SS y orden de captura (nombre).

Criterios de los valores (los mismos que `hermes/telemetry.py`): GPS válido, yaw normalizado a
[0, 360), pitch/roll limitados a ±180 (con aviso). Distancia (MeasuredDistanceToBlade) «blindada», como en el importador
legado: Hermes falla con valores vacíos y el Mavic 3E no tiene láser (reporta LRFStatus Normal con
distancia 0). El valor REAL del láser se conserva siempre que sea 0 < d <= 7 m (incluidos 3.1 a 3.9 m).
Solo si LRFTargetDistance falta/está vacío, es 0 o es MAYOR a 7 m se sustituye por un valor aleatorio
uniforme en [4.0, 5.0] redondeado a 3 decimales. Esos valores NO son mediciones reales. Activado por defecto (`shield=False` lo desactiva: entonces se conserva el valor
real y la celda vacía si falta); `rng` es inyectable para pruebas. Cada sustitución se avisa con la
foto, el valor original y el usado, más un resumen por turbina.
InspectionId queda vacío mientras no se conozca el ID de inspección SGRE. Cuando el usuario lo
escribe en el launcher, `update_workbook` ACTUALIZA EN SITIO solo esa columna (y, si se pide, las
distancias corregidas a mano de una secuencia): no se regenera, para que los aleatorios del blindado sigan
siendo exactamente los que se envían a la API.

Escritura atómica: se escribe a un temporal en la misma carpeta y se renombra; nunca queda un
archivo parcial. Un fallo de escritura (p. ej. archivo abierto en Excel) no debe tumbar nada:
`generate_safe` lo devuelve como mensaje.
"""
from __future__ import annotations

import logging
import math
import os
import random
import re
import tempfile
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from openpyxl import Workbook, load_workbook

from nexus_desktop.domain.exif import num, read_exif_batch
from nexus_desktop.domain.wtg_folder import BLADES, FACES, WtgFolder
from nexus_desktop.hermes import telemetry as tel
from nexus_desktop.hermes.telemetry import Telemetry
from nexus_desktop.singlestop.model import DIST_PLANNED, SOURCE_EXCEL, SOURCE_PHOTOS, SingleStopInspection

log = logging.getLogger(__name__)

SHEET = "Drone Inspection Data - GPS"
HEADERS = ("InspectionId", "TurbineName", "BladePosition", "BladeSide", "ImageFilePath", "GpsLatitude",
           "GpsLongitude", "GpsAltitude", "Pitch", "Roll", "Yaw", "SequenceDirection", "MeasuredDistanceToBlade")
SIDE_NAMES = {"LE": "LeadingEdge", "TE": "TrailingEdge", "PS": "PressureSide", "SS": "SuctionSide"}
SIDE_CODES = {v: k for k, v in SIDE_NAMES.items()}
SIDE_DIRECTION = {"LE": "RootToTip", "TE": "RootToTip", "PS": "TipToRoot", "SS": "TipToRoot"}
SUFFIX = "_inspection_data.xlsx"
SHIELD_MIN_M, SHIELD_MAX_M = 0.0, 7.0   # válido: 0 < d <= 7 (se conserva); vacío, 0 o > 7 se sustituye
SHIELD_LOW_M, SHIELD_HIGH_M = 4.0, 5.0  # rango del valor aleatorio
_UNSAFE_NAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]')

Row = tuple


class ExcelWriteError(Exception):
    """No se pudo escribir el Excel; el mensaje (español) dice el motivo y cómo resolverlo."""


@dataclass
class ExcelResult:
    path: Path
    rows: list[Row]
    warnings: list[str] = field(default_factory=list)
    substitutions: list[tuple[str, float | None, float]] = field(default_factory=list)  # (ruta, original, usado)
    total_distances: int = 0

    def substituted_by_sequence(self) -> dict[tuple[str, str], int]:
        counts: dict[tuple[str, str], int] = {}
        for rel, _orig, _used in self.substitutions:
            blade, side = rel.split("/")[:2]
            key = (blade, SIDE_CODES[side])
            counts[key] = counts.get(key, 0) + 1
        return counts


def excel_name(turbine: str) -> str:
    """`WTG79_inspection_data.xlsx` (el nombre de la turbina sin caracteres no válidos en archivos)."""
    safe = _UNSAFE_NAME.sub("_", turbine.strip()).strip(" .") or "WTG"
    return safe + SUFFIX


def _num(value):
    return None if value is None else float(value)


def _summarize(label: str, names: list[str]) -> str:
    sample = ", ".join(names[:3]) + ("…" if len(names) > 3 else "")
    return f"{label}: {len(names)} imagen(es) (p. ej. {sample})."


def shield_distance(value: float | None, rng) -> tuple[float, bool]:
    """(distancia a escribir, ¿fue sustituida?). Válida (0 < d <= 7) se conserva; falta, 0 o > 7 => aleatorio en [4, 5]."""
    if value is not None and math.isfinite(value) and SHIELD_MIN_M < value <= SHIELD_MAX_M:
        return value, False
    return round(rng.uniform(SHIELD_LOW_M, SHIELD_HIGH_M), 3), True


def build_rows(wtg: WtgFolder, exif: dict, turbine: str, inspection_id: str | int = "", *, shield: bool = True,
               rng=None):
    """(filas, avisos agregados, sustituciones). `exif`: {ruta: metadatos|None} (como `read_exif_batch`).
    Con `shield` las distancias se blindan (ver el docstring del módulo)."""
    rng = rng or random.Random()
    subs: list[tuple[str, float | None, float]] = []
    rows: list[Row] = []
    no_exif, no_gps, no_alt, no_dist, clipped = [], [], [], [], []
    ident = "" if inspection_id in (None, "") else str(inspection_id)
    for blade in BLADES:
        for face in FACES:
            for path in wtg.blades.get(blade, {}).get(face, []):
                meta = exif.get(path)
                t = tel.from_exif(meta, check_hermes_exif=False)
                if not meta:
                    no_exif.append(path.name)
                elif t.lat is None:
                    no_gps.append(path.name)
                if meta and t.alt is None:
                    no_alt.append(path.name)
                if meta and t.distance_raw is None and not shield:
                    no_dist.append(path.name)
                if any("recortad" in w for w in t.warnings):
                    clipped.append(path.name)
                rel = f"{blade}/{SIDE_NAMES[face]}/{path.name}"
                dist = t.distance_raw
                if shield:
                    dist, replaced = shield_distance(dist, rng)
                    if replaced:
                        subs.append((rel, t.distance_raw, dist))
                rows.append((ident, turbine, blade, SIDE_NAMES[face], rel,
                             t.lat, t.lon, t.alt, t.pitch if meta else None, t.roll if meta else None,
                             t.yaw if meta else None, SIDE_DIRECTION[face], dist))
    warnings = []
    for label, names in (("Sin EXIF legible", no_exif), ("GPS no válido (celdas vacías)", no_gps),
                         ("Sin altitud (celda vacía)", no_alt),
                         ("Sin distancia al aguijón del láser (celda vacía; blindado desactivado)", no_dist),
                         ("Pitch/roll fuera de ±180 recortados", clipped)):
        if names:
            warnings.append(_summarize(label, names))
    return rows, warnings, subs


def write_workbook(path: Path, rows: list[Row]) -> None:
    """Escribe el libro de forma atómica (temporal + renombrar). Lanza OSError si no se puede."""
    path = Path(path)
    wb = Workbook()
    ws = wb.active
    ws.title = SHEET
    ws.append(list(HEADERS))
    for row in rows:
        ws.append(list(row))
    fd, tmp = tempfile.mkstemp(prefix=".xlsx_", suffix=".tmp", dir=path.parent)
    os.close(fd)
    try:
        wb.save(tmp)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def _write_error(path: Path, exc: OSError) -> ExcelWriteError:
    reason = exc.strerror or str(exc)
    hint = ("Si el archivo está abierto en Excel, ciérralo" if isinstance(exc, PermissionError) else
            "Revisa que la carpeta exista, tenga espacio y permiso de escritura")
    return ExcelWriteError(f"No se pudo escribir {path.name} en {path.parent} ({reason}). {hint} y vuelve a "
                           "procesar la turbina (o genera el Excel de nuevo desde Ajustes avanzados).")


def generate(wtg: WtgFolder, exiftool: Path, turbine: str, inspection_id: str | int = "", *,
             reader: Callable[..., dict] = read_exif_batch, cancel: threading.Event | None = None,
             out_dir: Path | None = None, shield: bool = True, rng=None) -> ExcelResult:
    """Lee el EXIF de todas las imágenes y escribe `{turbine}_inspection_data.xlsx` en la carpeta de la
    turbina (reemplazándolo). Lanza ExcelWriteError si no se puede escribir; las excepciones del
    lector de EXIF se propagan."""
    paths = [p for b in BLADES for f in FACES for p in wtg.blades.get(b, {}).get(f, [])]
    exif = reader(paths, exiftool, cancel=cancel) if paths else {}
    rows, warnings, subs = build_rows(wtg, exif, turbine, inspection_id, shield=shield, rng=rng)
    target = Path(out_dir if out_dir is not None else wtg.path) / excel_name(turbine)
    try:
        write_workbook(target, rows)
    except OSError as exc:
        raise _write_error(target, exc) from exc
    return ExcelResult(target, rows, warnings, subs, len(rows))


def _single_stop_meta(shot, meta: dict | None) -> dict:
    """EXIF de la foto con los datos del vuelo encima: pitch/yaw/roll del `Shot` mandan; el GPS del `Shot`
    solo entra si el EXIF no trae uno válido. Así `tel.from_exif` formatea igual que en Standard."""
    merged = dict(meta or {})
    pitch, yaw, lat, lon, alt = (num(v) for v in (shot.pitch_deg, shot.yaw_deg, shot.lat, shot.lon, shot.alt_m))
    roll = num(shot.roll_deg)
    if roll is not None:
        merged["GimbalRollDegree"] = roll
        merged.pop("CameraRoll", None)
    if pitch is not None:
        merged["GimbalPitchDegree"] = pitch
        merged.pop("CameraPitch", None)
    if yaw is not None:
        merged["GimbalYawDegree"] = yaw
        merged.pop("FlightYawDegree", None)
    probe = tel.from_exif(merged, check_hermes_exif=False) if merged else Telemetry()
    if probe.lat is None and lat is not None and lon is not None:
        merged["GPSLatitude"], merged["GPSLongitude"] = lat, lon
    if probe.alt is None and alt is not None:
        merged["GPSAltitude"] = alt
    return merged


def _has_angle(shot_value, meta: dict | None, keys: tuple[str, ...]) -> bool:
    """¿Hay un valor de ángulo utilizable en el Shot o en alguna de las claves de EXIF que lee `from_exif`?"""
    if num(shot_value) is not None:
        return True
    return any(num((meta or {}).get(k)) is not None for k in keys)


def build_rows_single_stop(inspection: SingleStopInspection, exif: dict, turbine: str,
                           inspection_id: str | int = "") -> tuple[list[Row], list[str]]:
    """(filas, avisos agregados) de una inspección Single Stop. `exif`: {shot.path: metadatos|None}.
    A diferencia de `build_rows`, la distancia es la del `Shot` tal cual (sin blindado: se vuela a 9-12 m) y
    un ángulo que falta deja la celda vacía (no 0: al volver a abrir la carpeta por este Excel tiene que seguir
    faltando). En la carpeta de fotos el GPS y la altitud son los del `Shot`: ya salen de esa misma foto, con
    sus reglas (sin GPS no hay altitud; una sola referencia de altitud por cara)."""
    rows: list[Row] = []
    no_exif, no_gps, no_alt, no_dist, planned, clipped = [], [], [], [], [], []
    no_pitch, no_roll, no_yaw = [], [], []
    ident = "" if inspection_id in (None, "") else str(inspection_id)
    for blade in BLADES:
        for face in FACES:
            for shot in inspection.face(blade, face):
                name = shot.path.name
                meta = exif.get(shot.path)
                if not meta:
                    no_exif.append(name)
                merged = _single_stop_meta(shot, meta)
                t = tel.from_exif(merged, check_hermes_exif=False) if merged else Telemetry()
                lat, lon, alt = t.lat, t.lon, t.alt
                if inspection.source == SOURCE_PHOTOS:
                    lat, lon, alt = (num(v) for v in (shot.lat, shot.lon, shot.alt_m))
                    if lat is None or lon is None:
                        lat = lon = None
                if lat is None:
                    no_gps.append(name)
                if alt is None:
                    no_alt.append(name)
                if any("recortad" in w for w in t.warnings):
                    clipped.append(name)
                has_pitch = _has_angle(shot.pitch_deg, meta, ("GimbalPitchDegree", "CameraPitch"))
                has_roll = _has_angle(shot.roll_deg, meta, ("GimbalRollDegree", "CameraRoll"))
                has_yaw = _has_angle(shot.yaw_deg, meta, ("GimbalYawDegree", "FlightYawDegree"))
                for ok, missing in ((has_pitch, no_pitch), (has_roll, no_roll), (has_yaw, no_yaw)):
                    if not ok:
                        missing.append(name)
                dist = _num(shot.distance_m)
                if dist is not None and not math.isfinite(dist):
                    dist = None
                if dist is None:
                    no_dist.append(name)
                elif shot.distance_kind == DIST_PLANNED:
                    planned.append(name)
                rows.append((ident, turbine, blade, SIDE_NAMES[face], f"{blade}/{SIDE_NAMES[face]}/{name}",
                             lat, lon, alt, t.pitch if has_pitch else None, t.roll if has_roll else None,
                             t.yaw if has_yaw else None, SIDE_DIRECTION[face], dist))
    warnings = []
    for label, names in (("Sin EXIF legible (se usan los datos del vuelo)", no_exif),
                         ("GPS no válido (celdas vacías)", no_gps),
                         ("Sin altitud (celda vacía)", no_alt),
                         ("Sin distancia a la pala (celda vacía)", no_dist),
                         ("Distancia tomada del plan de vuelo", planned),
                         ("Pitch/roll fuera de ±180 recortados", clipped),
                         ("Sin inclinación de cámara (celda vacía)", no_pitch),
                         ("Sin alabeo de cámara (celda vacía)", no_roll),
                         ("Sin rumbo (celda vacía)", no_yaw)):
        if names:
            warnings.append(_summarize(label, names))
    return rows, warnings


def generate_single_stop(inspection: SingleStopInspection, exiftool: Path, turbine: str,
                         inspection_id: str | int = "", *, reader: Callable[..., dict] = read_exif_batch,
                         cancel: threading.Event | None = None) -> ExcelResult | None:
    """Escribe `{turbine}_inspection_data.xlsx` en la carpeta de la inspección (orígenes Nexus App y
    carpeta de fotos). Con origen Excel devuelve None sin leer EXIF ni escribir: se conserva el Excel que
    ya había. Lanza ExcelWriteError si no se puede escribir."""
    if inspection.source == SOURCE_EXCEL:
        return None
    paths = [s.path for s in inspection.shots]
    exif = reader(paths, exiftool, cancel=cancel) if paths else {}
    rows, warnings = build_rows_single_stop(inspection, exif, turbine, inspection_id)
    target = Path(inspection.folder) / excel_name(turbine)
    try:
        write_workbook(target, rows)
    except OSError as exc:
        raise _write_error(target, exc) from exc
    return ExcelResult(target, rows, warnings, [], len(rows))


def result_notes(result: ExcelResult) -> list[tuple[str, str]]:
    """Mensajes (nivel, texto) para el log de una generación del Excel."""
    notes = [("info", f"Excel de Hermes guardado: {result.path} ({len(result.rows)} filas).")]
    notes += [("warning", f"Excel de Hermes · {w}") for w in result.warnings]
    for rel, orig, used in result.substitutions:
        before = "vacía" if orig is None else f"{orig:g} m"
        notes.append(("warning", f"Distancia sustituida en {rel}: original {before} -> {used:g} m "
                                 "(aleatorio; no es medición)."))
    if result.substitutions:
        notes.append(("warning", f"{len(result.substitutions)} de {result.total_distances} distancias sustituidas "
                                 f"en {result.path.name}: NO son mediciones reales (blindado para Hermes)."))
    return notes


def generate_safe(wtg: WtgFolder, exiftool: Path, turbine: str, inspection_id: str | int = "",
                  **kw) -> tuple[ExcelResult | None, list[tuple[str, str]]]:
    """Como `generate` pero nunca falla: devuelve (resultado|None, [(nivel, mensaje)]) para el log."""
    try:
        result = generate(wtg, exiftool, turbine, inspection_id, **kw)
    except ExcelWriteError as exc:
        log.warning("No se pudo escribir el Excel de Hermes: %s", exc)
        return None, [("warning", str(exc))]
    except Exception as exc:  # EXIF ilegible, exiftool ausente…: el procesamiento no se toca
        log.warning("No se pudo generar el Excel de Hermes", exc_info=True)
        return None, [("warning", f"No se pudo generar {excel_name(turbine)}: {type(exc).__name__}: {exc}. "
                                  "El procesamiento no se ve afectado; vuelve a procesar o genéralo desde "
                                  "Ajustes avanzados.")]
    notes = result_notes(result)
    return result, notes


def update_workbook(path: Path, inspection_id: str | int | None = None,
                    distance_fixes: dict[tuple[str, str], float] | None = None,
                    valid_max_m: float = SHIELD_MAX_M) -> int:
    """Actualiza EN SITIO el Excel existente (escritura atómica) y devuelve el número de filas de datos.

    - `inspection_id`: pone ese valor (como texto) en la columna InspectionId de TODAS las filas.
    - `distance_fixes`: {(pala, lado «LE»…): metros}; en las filas de esa secuencia cuya distancia no es
      válida (vacía, 0 o > 7) pone el valor corregido (así el Excel coincide con lo enviado a la API).
      `valid_max_m`: tope de la distancia válida; en Single Stop 30 m, así sus distancias reales de 9-12 m
      nunca se reescriben.
    El resto de columnas y celdas no se tocan (no se vuelve a sortear nada).
    Lanza ExcelWriteError si no se puede escribir (archivo abierto en Excel, etc.) y ValueError si el
    archivo no tiene las cabeceras esperadas."""
    path = Path(path)
    try:
        wb = load_workbook(path)
    except PermissionError as exc:
        raise _write_error(path, exc) from exc
    try:
        ws = wb[SHEET] if SHEET in wb.sheetnames else wb.active
        header = tuple(c.value for c in next(ws.iter_rows(min_row=1, max_row=1)))
        if header[:len(HEADERS)] != HEADERS:
            raise ValueError("El Excel no tiene las cabeceras de Hermes esperadas.")
        count = 0
        for row in ws.iter_rows(min_row=2):
            if not any(c.value is not None for c in row):
                continue
            count += 1
            if inspection_id not in (None, ""):
                row[0].value = str(inspection_id)
            if distance_fixes:
                face = SIDE_CODES.get(row[3].value)
                fix = distance_fixes.get((row[2].value, face))
                cur = row[12].value
                if fix is not None and not (isinstance(cur, (int, float)) and 0 < cur <= valid_max_m):
                    row[12].value = fix
        fd, tmp = tempfile.mkstemp(prefix=".xlsx_", suffix=".tmp", dir=path.parent)
        os.close(fd)
        try:
            wb.save(tmp)
            os.replace(tmp, path)
        except OSError as exc:
            Path(tmp).unlink(missing_ok=True)
            raise _write_error(path, exc) from exc
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise
        return count
    finally:
        wb.close()


def read_rows(path: Path) -> list[Row]:
    """Filas de datos de un Excel con este formato (valida hoja y cabeceras)."""
    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        ws = wb[SHEET] if SHEET in wb.sheetnames else wb.active
        it = ws.iter_rows(values_only=True)
        header = next(it, None)
        if header is None or tuple(header[:len(HEADERS)]) != HEADERS:
            raise ValueError("El Excel no tiene las cabeceras de Hermes esperadas.")
        return [tuple(r[:len(HEADERS)]) for r in it if r and any(c is not None for c in r)]
    finally:
        wb.close()


def _row_telemetry(r: Row, max_distance: float = tel.DISTANCE_MAX_M) -> Telemetry:
    """Telemetría de una fila. Una fila con GPS y un ángulo vacío (el Excel de Single Stop deja vacío el
    ángulo que falta) se lee con 0, como cuando ese Excel escribía 0; solo en memoria, el archivo no se toca.
    (Las filas de Standard con ángulos vacíos no traen GPS: siguen igual.)"""
    angles = (r[8], r[9], r[10])
    if r[5] is not None and r[6] is not None:
        angles = tuple(0 if a is None else a for a in angles)
    meta = {"GPSLatitude": r[5], "GPSLongitude": r[6], "GPSAltitude": r[7], "GimbalPitchDegree": angles[0],
            "GimbalRollDegree": angles[1], "GimbalYawDegree": angles[2], "LRFTargetDistance": r[12]}
    return tel.from_exif({k: v for k, v in meta.items() if v is not None} or None, check_hermes_exif=False,
                         max_distance=max_distance)


def image_telemetry(rows: list[Row], max_distance: float = tel.DISTANCE_MAX_M
                    ) -> dict[tuple[str, str], dict[str, Telemetry]]:
    """{(pala, lado): {nombre de imagen: telemetría}} desde las filas del Excel (`max_distance`: tope de
    la distancia válida, 30 m en Single Stop)."""
    out: dict[tuple[str, str], dict[str, Telemetry]] = {}
    for r in rows:
        face = SIDE_CODES.get(r[3])
        if face is not None:
            out.setdefault((r[2], face), {})[Path(str(r[4])).name] = _row_telemetry(r, max_distance)
    return out


def sequence_telemetry(rows: list[Row], wtg: WtgFolder,
                       max_distance: float = tel.DISTANCE_MAX_M) -> dict[tuple[str, str], Telemetry]:
    """Telemetría por secuencia desde las filas del Excel: la fila de la primera imagen de la
    secuencia (como el legado; si no está, la primera fila del lado). Mismos criterios de validación."""
    first_row: dict[tuple[str, str], Row] = {}
    by_name: dict[tuple[str, str, str], Row] = {}
    for r in rows:
        face = SIDE_CODES.get(r[3])
        if face is None:
            continue
        first_row.setdefault((r[2], face), r)
        by_name[(r[2], face, Path(str(r[4])).name)] = r
    out = {}
    for blade in BLADES:
        for face in FACES:
            imgs = wtg.blades.get(blade, {}).get(face)
            if not imgs:
                continue
            r = by_name.get((blade, face, imgs[0].name)) or first_row.get((blade, face))
            if r is None:
                out[(blade, face)] = Telemetry(errors=["La secuencia no está en el Excel."], distance_max=max_distance)
                continue
            out[(blade, face)] = _row_telemetry(r, max_distance)
    return out
