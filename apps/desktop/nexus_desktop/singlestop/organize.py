"""Carpeta ordenada de una inspección Single Stop de Nexus App, foto de identificación y archivo `_single_stop.json`.

Las fotos se copian byte a byte a `<turbina>/<A|B|C>/<cara>/`, así `scan_wtg` y la subida no cambian.
Nunca se borra ni se modifica nada del origen; en el destino solo se añade o se rehace lo incompleto.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import threading
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Callable

from nexus_desktop.domain.exif import read_exif_batch
from nexus_desktop.domain.files import list_jpegs
from nexus_desktop.domain.reconstruction import FACE_FILE_NAMES
from nexus_desktop.domain.wtg_folder import BLADES, FACES
from nexus_desktop.singlestop.excel_source import SourceError, has_inspection_excel, load_excel_folder
from nexus_desktop.singlestop.model import SOURCE_NEXUS, Shot, SingleStopInspection
from nexus_desktop.singlestop.nexus_source import (
    NexusFlights, PlannedShot, check_assignment, is_result_json, match_files, time_offset_s)
from nexus_desktop.singlestop.photo_source import load_photo_folder
from nexus_desktop.storage.jsonio import write_json_atomic

SIDECAR = "_single_stop.json"          # en la raíz de la carpeta de la turbina
DISCARDED_DIR = "_descartadas"
SIDECAR_VERSION = 1
MISSING_ID_WARNING = "Falta la foto de identificación de la turbina."
_INVALID_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_EXIF_TIME = re.compile(r"(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})")
_CANCELLED = "Importación cancelada."


def _turbine_dirname(turbine: str) -> str:
    name = _INVALID_CHARS.sub("_", str(turbine)).strip().rstrip(". ")
    return name or "turbina"


def _reason(e: OSError) -> str:
    return e.strerror or str(e)


def _copy(src: Path, dst: Path) -> bool:
    """Copia `src` a `dst` por un temporal. Si `dst` ya existe con el mismo tamaño no hace nada (True si copió)."""
    tmp = dst.with_name(f".{dst.name}.tmp")
    try:
        if dst.is_file() and dst.stat().st_size == src.stat().st_size:
            return False
        dst.parent.mkdir(parents=True, exist_ok=True)
        try:
            shutil.copy2(src, tmp)
            os.replace(tmp, dst)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    except OSError as e:
        raise SourceError(f"No se pudo copiar «{Path(src).name}»: {_reason(e)}") from e
    return True


def _move(src: Path, dst: Path) -> None:
    """Mueve (nunca borra) `src` a `dst`."""
    try:
        dst.parent.mkdir(parents=True, exist_ok=True)
        os.replace(src, dst)
    except OSError as e:
        raise SourceError(f"No se pudo mover «{Path(src).name}»: {_reason(e)}") from e


def _is_jpeg(p: Path) -> bool:
    return p.is_file() and p.suffix.lower() in (".jpg", ".jpeg") and not p.name.startswith(".")


# ---------------------------------------------------------------- foto de identificación

def _search_dirs(card_folders: list[Path]) -> list[Path]:
    """Carpetas de la tarjeta y sus hermanas (mismo DCIM), sin repetir."""
    out: list[Path] = []
    for c in card_folders:
        c = Path(c)
        cands = [c]
        if c.parent.is_dir():
            cands += sorted(p for p in c.parent.iterdir() if p.is_dir())
        for d in cands:
            if d not in out:
                out.append(d)
    return out


def _blade_names(flights: NexusFlights) -> set[str]:
    return {s.expected_name for s in (*flights.kept, *flights.superseded) if s.expected_name}


def find_card_id_photo(flights: NexusFlights, card_folders: list[Path]) -> Path | None:
    """Foto de identificación en la tarjeta: la de la cabecera `idPhoto`; si no, la que termina en `ID`."""
    folders = _search_dirs(card_folders)
    files = [f for d in folders for f in list_jpegs(d)]
    blade_names = _blade_names(flights)

    def is_blade(f: Path) -> bool:
        return any(f.stem.startswith(n) for n in blade_names)

    header = flights.id_photo if isinstance(flights.id_photo, dict) else None
    expected = header.get("expectedFileName") if header else None
    if isinstance(expected, str) and expected:
        for f in files:
            if f.stem.startswith(expected) and not is_blade(f):
                return f

    candidates = [f for f in files if f.stem.endswith("ID") and not is_blade(f)]
    if not candidates:
        return None
    # Primera foto del vuelo 1 (por número de posición): su fecha de modificación acota la búsqueda.
    try:
        kept, _, _, _ = match_files(flights, [Path(c) for c in card_folders])
    except OSError:
        kept = {}
    first = [s for s in flights.kept if s.flight == 1 and s.seq in kept]
    if not first:  # sin foto de pala con que acotar, podría ser de otra turbina: que elija el técnico
        return None
    limit = kept[min(first, key=lambda s: s.seq).seq].stat().st_mtime
    before = [f for f in candidates if f.stat().st_mtime <= limit]
    return max(before, key=lambda f: f.stat().st_mtime) if before else None


def _free_name(folder: Path, name: str) -> Path:
    """`name` en `folder`; si ya existe, con sufijo `_1`, `_2`…"""
    cand, stem, suffix, n = folder / name, Path(name).stem, Path(name).suffix, 0
    while cand.exists():
        n += 1
        cand = folder / f"{stem}_{n}{suffix}"
    return cand


def set_id_photo(turbine_folder: Path, photo: Path) -> Path:
    """Copia la foto a `<carpeta>/<carpeta>_ID/` y devuelve la copia.

    Primero copia la nueva; después mueve (no borra) los demás JPG de esa carpeta a
    `_descartadas/ID_anteriores/`, para que la elegida sea la única que ve `scan_wtg`. Repetir la
    misma foto no hace nada. Si la copia falla, la carpeta queda como estaba.
    """
    turbine_folder, photo = Path(turbine_folder), Path(photo)
    id_dir = turbine_folder / f"{turbine_folder.name}_ID"
    dst = id_dir / photo.name
    tmp = id_dir / f".{photo.name}.new.tmp"
    try:
        same = dst.is_file() and dst.stat().st_size == photo.stat().st_size
        if not same:
            id_dir.mkdir(parents=True, exist_ok=True)
            try:
                shutil.copy2(photo, tmp)
            except OSError as e:
                raise SourceError(f"No se pudo copiar «{photo.name}»: {_reason(e)}") from e
        old_dir = turbine_folder / DISCARDED_DIR / "ID_anteriores"
        for old in list_jpegs(id_dir):
            if old == dst and same:
                continue
            _move(old, _free_name(old_dir, old.name))
        if not same:
            try:
                os.replace(tmp, dst)
            except OSError as e:
                raise SourceError(f"No se pudo copiar «{photo.name}»: {_reason(e)}") from e
    except OSError as e:
        raise SourceError(f"No se pudo copiar «{photo.name}»: {_reason(e)}") from e
    finally:
        tmp.unlink(missing_ok=True)
    _drop_missing_id_warning(turbine_folder)
    return dst


def _drop_missing_id_warning(turbine_folder: Path) -> None:
    """Quita el aviso de foto de identificación ausente del archivo de la inspección, si existe."""
    path = turbine_folder / SIDECAR
    if not path.is_file():
        return
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        warns = data.get("warnings")
        if isinstance(warns, list) and MISSING_ID_WARNING in warns:
            data["warnings"] = [w for w in warns if w != MISSING_ID_WARNING]
            write_json_atomic(path, data)
    except (OSError, ValueError, AttributeError) as e:
        raise SourceError(f"No se pudo actualizar {SIDECAR}: {e}") from e


def has_id_photo(turbine_folder: Path) -> bool:
    turbine_folder = Path(turbine_folder)
    if not turbine_folder.is_dir():
        return False
    return any(list_jpegs(d) for d in turbine_folder.iterdir() if d.is_dir() and d.name.upper().endswith("_ID"))


# ---------------------------------------------------------------- EXIF

def _exif_time(meta: dict | None) -> datetime | None:
    if not isinstance(meta, dict):
        return None
    for key in ("UTCAtExposure", "DateTimeOriginal", "CreateDate"):
        m = _EXIF_TIME.search(str(meta.get(key) or ""))
        if m:
            try:
                return datetime(*(int(g) for g in m.groups()))
            except ValueError:
                continue
    return None


# ---------------------------------------------------------------- organizar

def organize_nexus(flights: NexusFlights, card_folders: list[Path], json_paths: list[Path], dest: Path,
                   id_photo: Path | None, exif_reader, exiftool: Path,
                   progress: Callable[[str, float], None], cancel: threading.Event) -> SingleStopInspection:
    """Copia las fotos a la carpeta ordenada y devuelve la inspección y escribe el archivo `_single_stop.json`."""
    def check_cancel() -> None:
        if cancel.is_set():
            raise SourceError(_CANCELLED)

    card_folders = [Path(c) for c in card_folders]
    folder = Path(dest) / _turbine_dirname(flights.turbine)
    folder.mkdir(parents=True, exist_ok=True)
    kept, superseded, _unmentioned, match_warnings = match_files(flights, card_folders)
    warnings = list(flights.warnings) + list(match_warnings)

    claimed: dict[Path, Path] = {}             # destino -> origen que lo ocupa
    renamed: list[str] = []

    def claim(src: Path, dst: Path) -> Path:
        """Destino libre para `src`: si otro origen ya ocupa el nombre, se le añade `_1`, `_2`…"""
        n, cand = 0, dst
        while cand in claimed and claimed[cand] != src:
            n += 1
            cand = dst.with_name(f"{dst.stem}_{n}{dst.suffix}")
        if cand != dst:
            renamed.append(f"«{src.name}» → «{cand.name}»")
        claimed[cand] = src
        return cand

    jobs: list[tuple[Path, Path]] = []        # (origen, destino)
    planned: dict[int, tuple[PlannedShot, Path]] = {}
    per_face: dict[tuple[str, str], list[PlannedShot]] = defaultdict(list)
    for s in flights.kept:
        if s.blade in BLADES and s.face in FACES and s.seq in kept:
            per_face[(s.blade, s.face)].append(s)
    for (blade, face), shots in per_face.items():
        for s in sorted(shots, key=lambda p: p.seq):
            src = kept[s.seq]
            dst = claim(src, folder / blade / FACE_FILE_NAMES[face] / src.name)
            jobs.append((src, dst))
            planned[s.seq] = (s, dst)
    n_kept = len(jobs)
    for s in sorted(flights.superseded, key=lambda p: (p.flight, p.seq)):
        src = superseded.get(s.seq * 1000 + s.flight)
        if src is not None and s.face in FACE_FILE_NAMES:
            sub = folder / DISCARDED_DIR / f"{s.blade}_{FACE_FILE_NAMES[s.face]}_vuelo{s.flight}"
            jobs.append((src, claim(src, sub / src.name)))
    for j in json_paths:
        j = Path(j)
        jobs.append((j, claim(j, folder / j.name)))
    if renamed:
        warnings.append("Había nombres de archivo repetidos; se renombran: " + ", ".join(renamed) + ".")

    # Las pasadas sustituidas se mueven antes de copiar las vigentes (pueden compartir nombre).
    jobs = jobs[n_kept:] + jobs[:n_kept]
    discard_names = {FACE_FILE_NAMES[f] for f in FACES}
    total = max(len(jobs), 1)
    for i, (src, dst) in enumerate(jobs):
        check_cancel()
        progress(f"Copiando {src.name}", 0.7 * i / total)
        if DISCARDED_DIR in dst.relative_to(folder).parts[:1] and not dst.exists():
            # Reimportación: una pasada ya copiada a la carpeta de la pala que un vuelo posterior sustituye
            # se mueve (no se borra) a `_descartadas`.
            blade_part, _, rest = dst.parent.name.partition("_")
            face_part = rest.rsplit("_vuelo", 1)[0]
            old = folder / blade_part / face_part / src.name
            try:
                movable = (face_part in discard_names and old.is_file() and old.stat().st_size == src.stat().st_size)
            except OSError:
                movable = False
            if movable:
                _move(old, dst)
                continue
        _copy(src, dst)

    # Hora EXIF de las fotos copiadas: un desfase por vuelo y comprobación por foto.
    check_cancel()
    progress("Leyendo la hora de las fotos", 0.7)
    exif = exif_reader([dst for _, dst in planned.values()], exiftool, cancel=cancel) if planned else {}
    check_cancel()
    times = {seq: _exif_time(exif.get(dst)) for seq, (_, dst) in planned.items()}
    offsets: dict[int, float] = {}
    for flight in {s.flight for s, _ in planned.values()}:
        pairs = [(times[seq], s.time_utc) for seq, (s, _) in planned.items()
                 if s.flight == flight and times[seq] is not None and s.time_utc is not None]
        offsets[flight] = time_offset_s(pairs)

    shots: list[Shot] = []
    for (blade, face), plist in per_face.items():
        for order, s in enumerate(sorted(plist, key=lambda p: p.seq)):
            dst = planned[s.seq][1]
            shots.append(Shot(path=dst, blade=blade, face=face, order=order, lat=s.lat, lon=s.lon, alt_m=s.alt_m,
                              yaw_deg=s.yaw_deg, pitch_deg=s.pitch_deg, distance_m=s.distance_m,
                              distance_kind=s.distance_kind, root_m=s.root_m,
                              doubtful=check_assignment(s, times[s.seq], offsets[s.flight])))
    shots.sort(key=lambda s: (BLADES.index(s.blade), FACES.index(s.face), s.order))

    progress("Foto de identificación", 0.95)
    photo = Path(id_photo) if id_photo is not None else find_card_id_photo(flights, card_folders)
    if photo is not None:
        set_id_photo(folder, photo)
    elif not has_id_photo(folder):
        warnings.append(MISSING_ID_WARNING)
    progress("Listo", 1.0)
    inspection = SingleStopInspection(folder=folder, source=SOURCE_NEXUS, turbine=flights.turbine,
                                      blade_length_m=flights.blade_length_m, shots=shots, warnings=warnings)
    save_sidecar(inspection)
    return inspection


# ---------------------------------------------------------------- archivo de la inspección

def save_sidecar(inspection: SingleStopInspection) -> Path:
    folder = Path(inspection.folder)
    data = {
        "version": SIDECAR_VERSION, "source": inspection.source, "turbine": inspection.turbine,
        "blade_length_m": inspection.blade_length_m, "warnings": list(inspection.warnings),
        "shots": [{"file": Path(s.path).relative_to(folder).as_posix(), "blade": s.blade, "face": s.face,
                   "order": s.order, "lat": s.lat, "lon": s.lon, "alt_m": s.alt_m, "yaw_deg": s.yaw_deg,
                   "pitch_deg": s.pitch_deg, "distance_m": s.distance_m, "distance_kind": s.distance_kind,
                   "root_m": s.root_m, "doubtful": s.doubtful} for s in inspection.shots],
    }
    path = folder / SIDECAR
    try:
        write_json_atomic(path, data)
    except OSError as e:
        raise SourceError(f"No se pudo escribir {SIDECAR}: {_reason(e)}") from e
    return path


def _read_sidecar(folder: Path, path: Path) -> SingleStopInspection:
    bad = SourceError(f"El archivo {SIDECAR} de la carpeta está dañado. Importa de nuevo la inspección.")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise bad from None
    if not isinstance(data, dict) or data.get("version") != SIDECAR_VERSION:
        raise SourceError(f"El archivo {SIDECAR} es de una versión que esta aplicación no entiende.")
    root = folder.resolve()
    shots: list[Shot] = []
    try:
        for d in data["shots"]:
            if Path(d["file"]).is_absolute() or str(d["file"]).startswith(("/", "\\")):
                raise SourceError(f"El archivo {SIDECAR} tiene una ruta absoluta: {d['file']}.")
            p = (folder / d["file"]).resolve()
            if root not in p.parents:
                raise SourceError(f"El archivo {SIDECAR} apunta a una foto fuera de la carpeta: {d['file']}.")
            if not p.is_file():
                raise SourceError(f"Falta la foto «{d['file']}» que indica {SIDECAR}. Importa de nuevo la inspección.")
            shots.append(Shot(path=folder / d["file"], blade=d["blade"], face=d["face"], order=int(d["order"]),
                              lat=d["lat"], lon=d["lon"], alt_m=d["alt_m"], yaw_deg=d["yaw_deg"],
                              pitch_deg=d["pitch_deg"], distance_m=d["distance_m"],
                              distance_kind=d["distance_kind"], root_m=d["root_m"], doubtful=d["doubtful"]))
        return SingleStopInspection(folder=folder, source=str(data["source"]), turbine=str(data["turbine"]),
                                    blade_length_m=data["blade_length_m"], shots=shots,
                                    warnings=[str(w) for w in data["warnings"]])
    except (KeyError, TypeError, ValueError):
        raise bad from None


def _has_result_json(folder: Path) -> bool:
    try:
        return any(p.is_file() and is_result_json(p) for p in sorted(folder.glob("*.json")))
    except OSError:
        return False


def load_inspection(turbine_folder: Path, exiftool: Path | None = None,
                    exif_reader: Callable[..., dict] = read_exif_batch,
                    cancel: threading.Event | None = None) -> SingleStopInspection:
    """Con archivo `_single_stop.json` → inspección de Nexus App; con Excel de la inspección (o con
    archivos de resultado de Nexus App sin organizar, que `load_excel_folder` rechaza) → carpeta con
    Excel; si no → carpeta de fotos, con los metadatos de cada foto (`exiftool`, `exif_reader`)."""
    folder = Path(turbine_folder)
    sidecar = folder / SIDECAR
    if sidecar.is_file():
        insp = _read_sidecar(folder, sidecar)
        if has_id_photo(folder):
            insp.warnings = [w for w in insp.warnings if w != MISSING_ID_WARNING]
        return insp
    if has_inspection_excel(folder) or _has_result_json(folder):
        return load_excel_folder(folder)
    return load_photo_folder(folder, exiftool, exif_reader, cancel)
