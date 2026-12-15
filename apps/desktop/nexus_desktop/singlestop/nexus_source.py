"""Origen Nexus App: lee los JSON de resultado, une vuelos, empareja fotos y comprueba la asignación (sin E/S de imagen)."""
from __future__ import annotations

import json
import math
import re
import statistics
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from nexus_desktop.domain.files import list_jpegs
from nexus_desktop.domain.wtg_folder import BLADES, FACES
from nexus_desktop.singlestop.excel_source import SourceError
from nexus_desktop.singlestop.model import DIST_MEASURED, DIST_PLANNED

TIME_TOLERANCE_S = 5.0
POSITION_TOLERANCE_M = 3.0
EARTH_RADIUS_M = 6_371_000.0
QUARTER_HOUR_S = 900.0


@dataclass(frozen=True)
class PlannedShot:
    seq: int
    flight: int
    card_folder: str                  # `folder` del JSON
    blade: str
    face: str
    root_m: float
    status: str                       # captured | missing
    expected_name: str | None
    file_no: int | None
    time_utc: datetime | None
    lat: float | None
    lon: float | None
    alt_m: float | None
    yaw_deg: float | None
    pitch_deg: float | None
    distance_m: float | None
    distance_kind: str | None
    planned_lat: float | None         # None si el JSON no trae posición planificada
    planned_lon: float | None
    planned_alt_m: float | None


@dataclass
class NexusFlights:
    turbine: str
    blade_length_m: float | None
    kept: list[PlannedShot]           # una entrada por (pala, cara, seq) tras resolver repeticiones
    superseded: list[PlannedShot]     # pasadas anteriores de una cara repetida
    id_photo: dict | None             # cabecera `idPhoto` del primer vuelo, si existe
    warnings: list[str]


def _load(path: Path) -> dict | None:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def is_result_json(path: Path) -> bool:
    d = _load(path)
    return d is not None and "missionId" in d and "images" in d and "turbine" in d


def _num(v) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return float(v)


def _first(*vals):
    """Primer valor que no es None."""
    return next((v for v in vals if v is not None), None)


def _parse_time(s) -> datetime | None:
    if not isinstance(s, str) or not s:
        return None
    try:
        t = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    return t.replace(tzinfo=timezone.utc) if t.tzinfo is None else t.astimezone(timezone.utc)


def _naive_utc(t: datetime) -> datetime:
    return t.astimezone(timezone.utc).replace(tzinfo=None) if t.tzinfo else t


def _int(v, what: str, path: Path) -> int:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != int(v):
        raise SourceError(f"«{Path(path).name}» tiene un valor no numérico en «{what}»: {v!r}.")
    return int(v)


def _shot(img: dict, flight: int, folder: str, path: Path) -> PlannedShot:
    pl = img.get("planned") if isinstance(img.get("planned"), dict) else {}
    cap_raw = img.get("capture")
    if cap_raw is not None and not isinstance(cap_raw, dict):
        cap_raw = {}
    cap = cap_raw or {}
    sensor, clearance = _num(cap.get("sensorDistance")), _num(cap.get("modelClearance"))
    if sensor is not None and sensor > 0:
        dist, kind = sensor, DIST_MEASURED
    else:
        dist = _first(clearance if clearance and clearance > 0 else None, _num(img.get("distanceToComponent")))
        kind = DIST_PLANNED if dist is not None else None
    file_no = cap.get("fileNo")
    file_no = None if file_no is None else _int(file_no, "fileNo", path)
    name = cap.get("expectedFileName")
    return PlannedShot(
        seq=_int(img["seq"], "seq", path), flight=flight, card_folder=folder,
        blade=str(img.get("componentIndex")), face=str(img.get("componentView")),
        root_m=_num(img.get("distanceToRoot")) or 0.0, status=str(img.get("status")),
        expected_name=name if isinstance(name, str) and name else None,
        file_no=file_no,
        time_utc=_parse_time(cap.get("time")),
        lat=_first(_num(cap.get("lat")), _num(pl.get("lat"))),
        lon=_first(_num(cap.get("lon")), _num(pl.get("lon"))),
        alt_m=_first(_num(cap.get("alt")), _num(pl.get("alt"))),
        yaw_deg=_first(_num(cap.get("yaw")), _num(pl.get("yaw"))),
        pitch_deg=_first(_num(cap.get("gimbalPitch")), _num(pl.get("gimbalPitch"))),
        distance_m=dist, distance_kind=kind,
        planned_lat=_num(pl.get("lat")), planned_lon=_num(pl.get("lon")),
        planned_alt_m=_num(pl.get("alt")))


def read_flights(json_paths: list[Path]) -> NexusFlights:
    """Lee uno o varios JSON (vuelos de una misma turbina) y resuelve las caras repetidas."""
    if not json_paths:
        raise SourceError("No se ha elegido ningún archivo de resultado de Nexus App.")
    loaded: list[tuple[Path, dict]] = []
    for p in json_paths:
        d = _load(p)
        if d is None or not is_result_json(p):
            raise SourceError(f"«{Path(p).name}» no es un archivo de resultado de Nexus App.")
        loaded.append((Path(p), d))

    turbines = {str(d.get("turbine")).strip().casefold() for _, d in loaded}
    if len(turbines) > 1:
        detail = ", ".join(f"«{p.name}» ({d.get('turbine')})" for p, d in loaded)
        raise SourceError(f"Los archivos son de turbinas distintas: {detail}. Elige los de una sola turbina.")
    for p, d in loaded:
        d["flight"] = 1 if d.get("flight") is None else _int(d.get("flight"), "flight", p)
    by_flight: dict[int, list[Path]] = {}
    for p, d in loaded:
        by_flight.setdefault(d["flight"], []).append(p)
    for n, paths in by_flight.items():
        if len(paths) > 1:
            names = ", ".join(f"«{p.name}»" for p in paths)
            raise SourceError(f"Los archivos {names} son del mismo vuelo ({n}). Elige un archivo por vuelo.")

    loaded.sort(key=lambda pd: pd[1]["flight"])
    warnings: list[str] = []
    shots: list[PlannedShot] = []
    extras = non_blade = 0
    for path, d in loaded:
        flight, folder = d["flight"], str(d.get("folder") or "")
        for img in d.get("images") or []:
            if not isinstance(img, dict):
                continue
            if img.get("status") == "extra" or "seq" not in img:
                extras += 1
                continue
            if img.get("componentIndex") not in BLADES or img.get("componentView") not in FACES:
                non_blade += 1
                continue
            shots.append(_shot(img, flight, folder, path))
    if extras:
        warnings.append(f"Se ignoran {extras} foto(s) extra (hechas fuera de lo planificado).")

    if non_blade:
        warnings.append(f"{non_blade} entradas que no son de pala se ignoraron.")

    latest: dict[tuple[str, str], int] = {}
    for s in shots:
        key = (s.blade, s.face)
        latest[key] = max(latest.get(key, s.flight), s.flight)
    kept = [s for s in shots if s.flight == latest[(s.blade, s.face)]]
    superseded = [s for s in shots if s.flight != latest[(s.blade, s.face)]]
    missing: dict[tuple[str, str], list[int]] = {}
    for s in kept:
        if s.status != "captured":
            missing.setdefault((s.blade, s.face), []).append(s.seq)
    for (blade, face), seqs in sorted(missing.items()):
        seqs.sort()
        n, pos = len(seqs), ", ".join(str(q) for q in seqs)
        what = "1 foto planificada sin captura" if n == 1 else f"{n} fotos planificadas sin captura"
        warnings.append(f"Pala {blade}, cara {face}: {what} ({'posición' if n == 1 else 'posiciones'} {pos}).")
    first = loaded[0][1]
    blade_len = _num(first.get("bladeLength"))
    for _, d in loaded:
        blade_len = _first(_num(d.get("bladeLength")), blade_len)
    id_photo = first.get("idPhoto")
    return NexusFlights(turbine=str(first.get("turbine")).strip(), blade_length_m=blade_len, kept=kept,
                        superseded=superseded, id_photo=id_photo if isinstance(id_photo, dict) else None,
                        warnings=warnings)


def _card_for(folder: str, card_folders: list[Path]) -> Path | None:
    if folder:
        for test in (lambda n: n == folder, lambda n: n.endswith(folder), lambda n: folder in n):
            for c in card_folders:
                if test(Path(c).name):
                    return Path(c)
    return Path(card_folders[0]) if len(card_folders) == 1 else None


_ID_STEM = re.compile(r"_ID(?:_[A-Za-z0-9]+)?$")  # …_ID, …_ID_V, …_V_ID (letra de lente)


def _find_file(shot: PlannedShot, files: list[Path], taken: set[Path],
               id_prefix: str | None = None) -> tuple[Path | None, list[Path]]:
    """(archivo elegido, variantes de lente descartadas)."""
    free = [f for f in files if f not in taken]
    found: list[Path] = []
    if shot.expected_name:
        rx = re.compile(re.escape(shot.expected_name) + r"(?:_.*)?$")
        found = [f for f in free if rx.match(f.stem)]
    if not found and shot.file_no is not None:
        rx = re.compile(rf"_{shot.file_no:04d}(?:_[A-Za-z0-9]+)?$")
        found = [f for f in free if rx.search(f.stem) and not _ID_STEM.search(f.stem)
                 and not (id_prefix and f.stem.startswith(id_prefix))]
    if not found:
        return None, []
    found.sort(key=lambda f: f.name)
    return found[0], found[1:]


def match_files(flights: NexusFlights, card_folders: list[Path]):
    """Empareja cada foto capturada con su JPG: (seq → archivo, seq·1000+vuelo → archivo, sin mencionar, avisos)."""
    warnings: list[str] = []
    kept: dict[int, Path] = {}
    superseded: dict[int, Path] = {}
    taken: set[Path] = set()
    header = flights.id_photo if isinstance(flights.id_photo, dict) else {}
    id_name = header.get("expectedFileName")
    id_prefix = id_name if isinstance(id_name, str) and id_name else None
    listing: dict[Path, list[Path]] = {}
    for c in card_folders:
        listing[Path(c)] = list_jpegs(Path(c))

    for shots, out, keyf in ((flights.kept, kept, lambda s: s.seq),
                             (flights.superseded, superseded, lambda s: s.seq * 1000 + s.flight)):
        for s in shots:
            if s.status != "captured":
                continue
            card = _card_for(s.card_folder, [Path(c) for c in card_folders])
            found, extra = _find_file(s, listing.get(card, []), taken, id_prefix) if card else (None, [])
            if found is None:
                warnings.append(f"Falta la foto de la posición {s.seq} (pala {s.blade}, cara {s.face}, "
                                f"vuelo {s.flight}): no está en la tarjeta.")
                continue
            taken.add(found)
            taken.update(extra)
            if extra:
                warnings.append(f"Para la posición {s.seq} (pala {s.blade}, cara {s.face}) se usa «{found.name}»; "
                                f"se dejaron {len(extra)} variante(s) de lente.")
            out[keyf(s)] = found
    unmentioned = [f for files in listing.values() for f in files if f not in taken]
    for f in unmentioned:
        warnings.append(f"La foto «{f.name}» no aparece en ningún archivo de resultado.")
    return kept, superseded, unmentioned, warnings


def time_offset_s(pairs: list[tuple[datetime, datetime]]) -> float:
    """Mediana de (hora EXIF - hora de captura), al cuarto de hora más cercano (el EXIF no trae zona)."""
    if not pairs:
        return 0.0
    med = statistics.median((_naive_utc(e) - _naive_utc(c)).total_seconds() for e, c in pairs)
    return round(med / QUARTER_HOUR_S) * QUARTER_HOUR_S


def _distance_3d_m(shot: PlannedShot) -> float:
    mean_lat = math.radians((shot.lat + shot.planned_lat) / 2)
    dy = math.radians(shot.lat - shot.planned_lat) * EARTH_RADIUS_M
    dx = math.radians(shot.lon - shot.planned_lon) * math.cos(mean_lat) * EARTH_RADIUS_M
    dz = (shot.alt_m - shot.planned_alt_m) if shot.alt_m is not None and shot.planned_alt_m is not None else 0.0
    return math.sqrt(dx * dx + dy * dy + dz * dz)


def check_assignment(shot: PlannedShot, exif_time: datetime | None, offset_s: float) -> str | None:
    """Motivo si la asignación es dudosa (hora o posición), o None."""
    if exif_time is not None and shot.time_utc is not None:
        diff = (_naive_utc(exif_time) - _naive_utc(shot.time_utc)).total_seconds() - offset_s
        if abs(diff) > TIME_TOLERANCE_S:
            return f"la hora no coincide ({diff:+.0f} s)"
    if (shot.lat is not None and shot.lon is not None
            and shot.planned_lat is not None and shot.planned_lon is not None):
        d = _distance_3d_m(shot)
        if d > POSITION_TOLERANCE_M:
            return f"a {d:.1f} m de su posición planificada"
    return None
