"""Inspección procesada y lista para subir: `{wtg}_inspeccion_lista.json` dentro de la carpeta WTG.

Guarda lo que `build_upload_plan` necesita para subir más tarde, incluso tras cerrar y volver a
abrir la app: nombre de la turbina, longitud de pala y, por sección, cara, pala, tira, tamaño,
calibración (en píxeles de la tira ORIGINAL: no se pre-escala, el orquestador de la subida la
escala) y las fotos con radio, GSD y la dirección de captura. Desde la versión 4, también el eje de
la pala por foto y el anclaje del radio de Single Stop (None en Standard y en versiones anteriores).

Todas las rutas son relativas a la carpeta WTG (separador «/»), así el archivo sobrevive a mover
o renombrar la carpeta. No lleva sesión, proyecto ni turbina del servidor (la máquina elegida al
importar va en la jornada, `pending.json`) ni credenciales. La escritura es atómica (temporal + reemplazo) y nunca borra datos del técnico.
Al cargar se valida versión, tipos y que existan las tiras y las fotos; cualquier problema es un
`ReadyError` con un mensaje en español. La confianza del radio de cada cara se rebaja, si hace
falta, a lo que permiten sus anclas confirmadas (`_supported_confidence`).
"""
from __future__ import annotations

import json
import logging
import math
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path, PurePosixPath, PureWindowsPath

from nexus_desktop import config
from nexus_desktop.storage import jsonio, pending
from nexus_desktop.domain.reconstruction import PhotoResult, SectionResult
from nexus_desktop.domain.wtg_folder import BLADES, FACES, scan_wtg
from nexus_desktop.singlestop.model import METHOD_SINGLE_STOP, METHOD_STANDARD

log = logging.getLogger(__name__)

VERSION = 4            # 2: por foto gsd_source / gsd_confidence / gsd_estimated; 3: method / source;
                       # 4: por foto axis_image_deg / axis_view_deg / focal_px / s_m / center_row_px /
                       # axis_confidence y por sección radius_confidence / anchors
SUPPORTED_VERSIONS = (1, 2, 3, 4)  # la 1 y la 2 (sin method) se siguen leyendo como Standard
METHODS = (METHOD_STANDARD, METHOD_SINGLE_STOP)
NO_ID_PHOTO = ("Falta la foto de identificación de la turbina. Elígela en la pantalla de importar.")
GSD_SOURCES = ("lrf", "altitude", "focus", "mosaic_calibration")
GSD_CONFIDENCES = ("high", "medium", "low")
AXIS_CONFIDENCES = ("high", "low")
RADIUS_CONFIDENCES = ("high", "medium", "low")
AXIS_FIELDS = ("axis_image_deg", "axis_view_deg", "focal_px", "s_m", "center_row_px", "axis_confidence")
ANCHOR_ROWS = ("root_row_px", "tip_row_px")
ANCHOR_FLAGS = ("root_confirmed", "tip_confirmed")
FILE_SUFFIX = "_inspeccion_lista.json"
STATUS_READY = "ready"
STATUS_UPLOADED = "uploaded"
MAX_NAMED = 3  # cuántos archivos que faltan se nombran en el mensaje

CORRUPT = ("El archivo de la inspección guardada ({name}) está dañado o no se puede leer. Abre la "
           "carpeta de nuevo con «Importar carpeta WTG» y vuelve a procesarla.")
NO_FILE = ("No hay datos guardados para subir en esta carpeta. Ábrela con «Importar carpeta WTG» y "
           "procésala de nuevo.")
NO_FOLDER = "La carpeta de la inspección ya no existe (¿la moviste o la borraste?): {folder}"
BAD_VERSION = ("La inspección guardada es de otra versión de la app (versión {version}) y esta no la "
               "puede leer. Vuelve a procesar la carpeta.")
OUTSIDE = ("La inspección guardada apunta a un archivo fuera de la carpeta ({name}). Vuelve a "
           "procesar la carpeta.")
MISSING_STRIPS = ("Faltan tiras de la inspección guardada: {names}{more}. Vuelve a procesar la carpeta "
                  "para generarlas.")
MISSING_PHOTOS = ("Faltan fotos de la inspección guardada: {names}{more}. Comprueba que la carpeta "
                  "WTG está completa (¿se movieron o borraron fotos?).")


class ReadyError(Exception):
    """El archivo de la inspección lista no existe, está dañado o no coincide con la carpeta
    (mensaje legible en español, sin trazas)."""


# Fallos al guardar que la interfaz debe explicar (disco/permisos o datos no válidos).
SAVE_ERRORS = (OSError, ReadyError, TypeError, ValueError)


def save_error_text(exc: Exception) -> str:
    """Causa de un fallo al guardar, en español y sin rutas del usuario ni texto crudo de la excepción:
    distingue «no se pudo escribir» (espacio/permisos) de «los datos no son válidos»."""
    if isinstance(exc, ReadyError):
        return f"Los datos de la inspección no son válidos: {exc}"
    if isinstance(exc, OSError):
        return ("No se pudo escribir en la carpeta de la inspección: revisa que haya espacio en el "
                "disco o la tarjeta y que tengas permisos de escritura.")
    return ("Los datos de la inspección no son válidos y no se pudieron guardar "
            f"(error interno: {type(exc).__name__}).")


@dataclass
class ReadyInspection:
    folder: Path
    status: str
    turbine_name: str
    blade_length_m: float
    sections: list[SectionResult]
    wtg: object  # WtgFolder leída de nuevo de la carpeta
    method: str = METHOD_STANDARD
    source: str | None = None  # origen Single Stop (nexus_app / excel_folder / photo_folder); None en Standard

    def to_state(self):
        """AppState con lo necesario para subir (sin proyecto ni turbina: salen de la jornada)."""
        from nexus_desktop.ui.app import AppState

        state = AppState()
        state.wtg = self.wtg
        state.turbine_name = self.turbine_name
        state.blade_length_m = self.blade_length_m
        state.sections = list(self.sections)
        state.method = self.method
        state.source = self.source
        state.strips = {(s.blade, s.face): s.strip_path for s in self.sections}
        return state


def _wtg_name(folder: Path) -> str:
    return Path(folder).name.replace(" ", "")


def ready_path(folder: Path) -> Path:
    return Path(folder) / f"{_wtg_name(folder)}{FILE_SUFFIX}"


def find_file(folder: Path) -> Path | None:
    """El archivo de la carpeta: el que lleva su nombre o, si la carpeta se renombró, el único
    `*_inspeccion_lista.json` que haya. None si no hay o hay varios sin cuál elegir."""
    folder = Path(folder)
    exact = ready_path(folder)
    if exact.is_file():
        return exact
    try:
        found = sorted(p for p in folder.glob(f"*{FILE_SUFFIX}") if p.is_file())
    except OSError:
        return None
    return found[0] if len(found) == 1 else None


# --- escritura ------------------------------------------------------------------------------

def _rel(folder: Path, path: Path) -> str:
    """Ruta relativa a la carpeta con «/»; una ruta fuera de la carpeta no se guarda tal cual."""
    try:
        return PurePosixPath(*Path(path).relative_to(folder).parts).as_posix()
    except ValueError:
        raise ReadyError(OUTSIDE.format(name=Path(path).name)) from None


def _plain(value):
    """Tipos de Python puros para el JSON: la reconstrucción real deja np.float64/np.int64/np.bool_
    (cv2, numpy), que `json` no sabe escribir."""
    if isinstance(value, dict):
        return {str(k): _plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain(v) for v in value]
    item = getattr(value, "item", None)  # escalares de numpy
    if callable(item) and not isinstance(value, (str, bytes)) and getattr(value, "shape", None) == ():
        value = item()
    if isinstance(value, float) and not math.isfinite(value):
        return None  # NaN/inf no son JSON válido
    return value


def save_ready(state) -> Path:
    """Guarda el estado procesado en la carpeta WTG y devuelve la ruta del archivo."""
    if state.wtg is None or not state.sections or not state.blade_length_m:
        raise ReadyError("No hay una inspección procesada que guardar.")
    method = getattr(state, "method", METHOD_STANDARD)
    if method == METHOD_SINGLE_STOP and state.wtg.id_photo is None:
        raise ReadyError(NO_ID_PHOTO)
    source = getattr(state, "source", None)
    single_stop = getattr(state, "single_stop", None)
    if source is None and single_stop is not None:
        source = single_stop.source
    folder = Path(state.wtg.path)
    data = {
        "version": VERSION,
        "method": method,
        "source": source if method == METHOD_SINGLE_STOP else None,
        "status": STATUS_READY,
        "app_version": config.VERSION,
        "saved_at": datetime.now().isoformat(timespec="seconds"),
        "turbine_name": state.turbine_name or folder.name,
        "blade_length_m": state.blade_length_m,
        "sections": [{
            "blade": s.blade, "face": s.face, "strip": _rel(folder, s.strip_path),
            "width_px": s.width_px, "height_px": s.height_px, "direction": s.direction,
            "calibration": s.calibration, "warnings": list(s.warnings),
            "radius_confidence": s.radius_confidence, "anchors": s.anchors,
            "photos": [{"file": _rel(folder, p.path), "radius_m": p.radius_m, "gsd_mm_px": p.gsd_mm_px,
                        "gsd_source": p.gsd_source, "gsd_confidence": p.gsd_confidence,
                        "gsd_estimated": bool(p.gsd_estimated),
                        **{f: getattr(p, f) for f in AXIS_FIELDS}} for p in s.photos],
        } for s in state.sections],
    }
    path = ready_path(folder)
    jsonio.write_json_atomic(path, _plain(data))
    return path


def register_ready(state, keep_existing: bool = False, user: str = "") -> Path:
    """Guarda la inspección (`save_ready`) y la anota en la lista local (`pending.json`) como «Lista
    para subir»: con el proyecto y la máquina elegidos al importar (nombres e ids) y el correo de
    `user` (la jornada es de quien la armó); sin máquina, solo con el nombre de la turbina.
    `keep_existing`: si la carpeta ya figura en la lista (p. ej. con una subida interrumpida) se deja
    su estado; con máquina elegida se actualizan igual sus nombres e ids, para que la entrada nunca
    apunte a otra máquina que la del archivo recién guardado. Puede lanzar ReadyError u OSError."""
    path = save_ready(state)
    folder = Path(state.wtg.path)
    project, asset = getattr(state, "project", None), getattr(state, "asset", None)
    status = STATUS_READY
    if keep_existing:
        existing = next((e for e in pending.load() if pending.key(e.folder) == pending.key(folder)), None)
        if existing is not None:
            if project is None or asset is None:
                return path
            status = existing.status
    pending.save_status(folder, project.name if project is not None else "",
                        asset.name if asset is not None else (state.turbine_name or folder.name), status,
                        project_id=project.id if project is not None else "",
                        asset_id=asset.id if asset is not None else "", user=user)
    return path


def mark_uploaded(folder: Path) -> None:
    """Tras una subida completa: el archivo pasa a «uploaded» (los datos se conservan). Sin
    archivo o ilegible no hace nada."""
    path = find_file(folder)
    if path is None:
        return
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            data["status"] = STATUS_UPLOADED
            jsonio.write_json_atomic(path, _plain(data))
    except (OSError, ValueError) as exc:  # la subida ya terminó: no se hace fallar por esto
        log.warning("No se pudo marcar como subida la inspección guardada (%s)", type(exc).__name__)


# --- lectura y validación -------------------------------------------------------------------

def _is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _is_int(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _optional_number(value) -> bool:
    return value is None or _is_number(value)


def _safe_relative(text: object) -> PurePosixPath:
    if not isinstance(text, str) or not text.strip():
        raise ValueError
    if PureWindowsPath(text).is_absolute() or PureWindowsPath(text).drive or text.startswith(("/", "\\")):
        raise ReadyError(OUTSIDE.format(name=text))
    rel = PurePosixPath(text.replace("\\", "/"))
    if ".." in rel.parts:
        raise ReadyError(OUTSIDE.format(name=text))
    return rel


def _parse_photo(folder: Path, item) -> PhotoResult:
    if not (isinstance(item, dict) and _optional_number(item.get("radius_m"))
            and _optional_number(item.get("gsd_mm_px"))
            and item.get("gsd_source") in (None, *GSD_SOURCES)
            and item.get("gsd_confidence") in (None, *GSD_CONFIDENCES)
            and isinstance(item.get("gsd_estimated", False), bool)):  # versión 1: sin estos campos
        raise ValueError
    if item.get("gsd_estimated", False):  # un GSD estimado es siempre de la tira y de confianza baja
        gsd = item.get("gsd_mm_px")
        if not (_is_number(gsd) and gsd > 0 and item.get("gsd_source") == "mosaic_calibration"
                and item.get("gsd_confidence") == "low"):
            raise ValueError
    # versión 4: eje de la pala por foto (versiones anteriores y Standard: sin estos campos o None)
    if not (all(_optional_number(item.get(f)) for f in ("axis_image_deg", "axis_view_deg", "s_m", "center_row_px"))
            and (item.get("focal_px") is None or (_is_number(item["focal_px"]) and item["focal_px"] > 0))
            and item.get("axis_confidence") in (None, *AXIS_CONFIDENCES)):
        raise ValueError
    rel = _safe_relative(item.get("file"))
    return PhotoResult(folder.joinpath(*rel.parts), item.get("radius_m"), item.get("gsd_mm_px"),
                       gsd_source=item.get("gsd_source"), gsd_confidence=item.get("gsd_confidence"),
                       gsd_estimated=item.get("gsd_estimated", False),
                       **{f: item.get(f) for f in AXIS_FIELDS})


def _parse_anchors(value) -> dict | None:
    if value is None:
        return None
    if not (isinstance(value, dict) and all(_is_number(value.get(k)) for k in ANCHOR_ROWS)
            and all(isinstance(value.get(k), bool) for k in ANCHOR_FLAGS)):
        raise ValueError
    return {**{k: float(value[k]) for k in ANCHOR_ROWS}, **{k: value[k] for k in ANCHOR_FLAGS}}


def _supported_confidence(level: str | None, anchors: dict | None) -> str | None:
    """La confianza del radio que permiten las anclas confirmadas: con las dos, «high»; con una, como
    mucho «medium»; sin ninguna (o sin anclas), «low». Solo baja, nunca sube; None se queda en None."""
    if level is None:
        return None
    confirmed = 0 if anchors is None else sum(bool(anchors[k]) for k in ANCHOR_FLAGS)
    allowed = ("low", "medium", "high")[confirmed]
    rank = {"low": 0, "medium": 1, "high": 2}
    return level if rank[level] <= rank[allowed] else allowed


def _parse_section(folder: Path, item) -> SectionResult:
    if not (isinstance(item, dict) and item.get("blade") in BLADES and item.get("face") in FACES
            and _is_int(item.get("width_px")) and item["width_px"] > 0
            and _is_int(item.get("height_px")) and item["height_px"] > 0
            and isinstance(item.get("direction", "unknown"), str)
            and isinstance(item.get("calibration"), (dict, type(None)))
            and isinstance(item.get("photos"), list)
            and isinstance(item.get("warnings", []), list)
            and item.get("radius_confidence") in (None, *RADIUS_CONFIDENCES)):
        raise ValueError
    rel = _safe_relative(item.get("strip"))
    anchors = _parse_anchors(item.get("anchors"))
    return SectionResult(
        blade=item["blade"], face=item["face"], strip_path=folder.joinpath(*rel.parts),
        width_px=item["width_px"], height_px=item["height_px"],
        calibration=item.get("calibration") or {},
        photos=[_parse_photo(folder, p) for p in item["photos"]],
        direction=item.get("direction", "unknown"),
        warnings=[str(w) for w in item.get("warnings", [])],
        radius_confidence=_supported_confidence(item.get("radius_confidence"), anchors), anchors=anchors)


def _named(paths: list[Path]) -> tuple[str, str]:
    names = ", ".join(p.name for p in paths[:MAX_NAMED])
    return names, f" (y {len(paths) - MAX_NAMED} más)" if len(paths) > MAX_NAMED else ""


def load_ready(folder: Path) -> ReadyInspection:
    """Lee y valida la inspección guardada de `folder`. Lanza ReadyError con un mensaje claro."""
    folder = Path(folder)
    if not folder.is_dir():
        raise ReadyError(NO_FOLDER.format(folder=folder))
    path = find_file(folder)
    if path is None:
        raise ReadyError(NO_FILE)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):  # UnicodeDecodeError y JSONDecodeError son ValueError
        raise ReadyError(CORRUPT.format(name=path.name)) from None
    if not isinstance(data, dict):
        raise ReadyError(CORRUPT.format(name=path.name))
    version = data.get("version")
    if _is_int(version) and version not in SUPPORTED_VERSIONS:
        raise ReadyError(BAD_VERSION.format(version=version))
    if data.get("method", METHOD_STANDARD) not in METHODS:
        raise ReadyError(BAD_VERSION.format(version=version))
    try:
        if version not in SUPPORTED_VERSIONS or not isinstance(data.get("turbine_name"), str):
            raise ValueError
        length = data.get("blade_length_m")
        sections_raw = data.get("sections")
        if not (_is_number(length) and length > 0 and isinstance(sections_raw, list) and sections_raw):
            raise ValueError
        status = data.get("status", STATUS_READY)
        if not isinstance(status, str):
            raise ValueError
        sections = [_parse_section(folder, s) for s in sections_raw]
        method = data.get("method", METHOD_STANDARD)  # versiones 1 y 2: siempre Standard
        source = data.get("source")
        if not (source is None or isinstance(source, str)):
            raise ValueError
    except ValueError:
        raise ReadyError(CORRUPT.format(name=path.name)) from None
    missing_strips = [s.strip_path for s in sections if not s.strip_path.is_file()]
    if missing_strips:
        names, more = _named(missing_strips)
        raise ReadyError(MISSING_STRIPS.format(names=names, more=more))
    missing_photos = [p.path for s in sections for p in s.photos if not p.path.is_file()]
    if missing_photos:
        names, more = _named(missing_photos)
        raise ReadyError(MISSING_PHOTOS.format(names=names, more=more))
    try:
        wtg = scan_wtg(folder)
    except OSError:
        raise ReadyError(NO_FOLDER.format(folder=folder)) from None
    for s in sections:  # el orden de las fotos de cada cara es el que se procesó (p. ej. si se invirtió)
        current = wtg.blades.get(s.blade, {}).get(s.face)
        saved = [p.path for p in s.photos]
        if current is not None and sorted(map(str, current)) == sorted(map(str, saved)):
            wtg.blades[s.blade][s.face] = saved
    return ReadyInspection(folder=folder, status=status, turbine_name=data["turbine_name"] or folder.name,
                           blade_length_m=float(length), sections=sections, wtg=wtg,
                           method=method, source=source)
