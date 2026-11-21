"""Plan de subida a Hermes desde la carpeta de un WTG (módulo sin Tk).

Un plan es una lista de secuencias (pala × lado) con sus imágenes y la telemetría que se enviará,
tomada del EXIF de la PRIMERA imagen de cada secuencia. Las secuencias con datos que Hermes
rechazaría (GPS inválido, distancia fuera de [3, 6] m…) quedan BLOQUEADAS con su motivo, hasta que
el usuario corrija la distancia a mano o elija explícitamente sustituirla por 4.5 m.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from nexus_desktop.domain.exif import read_exif_batch
from nexus_desktop.domain.wtg_folder import BLADES, FACES, WtgFolder
from nexus_desktop.hermes import excel as xl
from nexus_desktop.hermes import telemetry as tel
from nexus_desktop.hermes.telemetry import Telemetry

SIDE_NAMES = {"LE": "LeadingEdge", "TE": "TrailingEdge", "PS": "PressureSide", "SS": "SuctionSide"}
_TURBINE_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

INSPECTION_ID_HELP = "El ID de inspección (SGRE) es obligatorio: un número entero positivo, p. ej. 496."
TURBINE_HELP = ("El nombre de la turbina solo admite letras, dígitos, guion y guion bajo (sin espacios), "
                "tal como está en Hermes.")


def parse_inspection_id(text: str) -> int:
    """ID de inspección: entero positivo en ASCII. Lanza ValueError con un mensaje en español."""
    value = (text or "").strip()
    if not value:
        raise ValueError(INSPECTION_ID_HELP)
    if not (value.isascii() and value.isdigit()) or int(value) <= 0:
        raise ValueError("El ID de inspección debe ser un número entero positivo (sin letras ni signos).")
    return int(value)


def validate_turbine_name(text: str) -> str:
    """Nombre de turbina seguro para la URL (letras, dígitos, guion, guion bajo). ValueError si no."""
    value = (text or "").strip()
    if not value:
        raise ValueError("Escribe el nombre de la turbina tal como está en Hermes.")
    if not _TURBINE_RE.match(value):
        raise ValueError(TURBINE_HELP)
    return value


def suggest_turbine_name(folder_name: str) -> str:
    """Propuesta desde el nombre de la carpeta: lo no admitido pasa a «-». Siempre editable."""
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "-", folder_name.strip()).strip("-")
    return cleaned[:64]


def parse_distance(text: str) -> float:
    """Distancia manual en metros (acepta coma decimal). ValueError si no es número o está fuera de [3, 6]."""
    try:
        value = float((text or "").strip().replace(",", "."))
    except ValueError:
        raise ValueError("Escribe la distancia como un número en metros, p. ej. 4.5.") from None
    if not tel.in_range(value):
        raise ValueError(f"La distancia debe estar entre {tel.DISTANCE_MIN_M:g} y {tel.DISTANCE_MAX_M:g} m "
                         "(rango que acepta Hermes).")
    return value


@dataclass
class SequencePlan:
    blade: str
    face: str
    images: list[Path]
    telemetry: Telemetry
    substituted_count: int = 0               # distancias del Excel sustituidas por el blindado
    distance_override: float | None = None   # corrección manual (ya validada)
    substitute_default: bool = False         # «sustituir por 4.5 m» (explícito, desmarcado por defecto)

    @property
    def key(self) -> tuple[str, str]:
        return (self.blade, self.face)

    @property
    def side(self) -> str:
        return SIDE_NAMES[self.face]

    @property
    def label(self) -> str:
        return f"Pala {self.blade} · {self.face}"

    def effective_distance(self) -> tuple[float | None, str]:
        """(distancia que se enviaría, origen: «exif», «manual» o «sustituida»)."""
        if self.distance_override is not None:
            return self.distance_override, "manual"
        if self.telemetry.distance_ok:
            return self.telemetry.distance_raw, "exif"
        if self.substitute_default:
            return tel.DEFAULT_DISTANCE_M, "sustituida"
        return None, "falta"

    def block_reason(self) -> str | None:
        """Por qué no se puede subir esta secuencia (None si se puede)."""
        reasons = list(self.telemetry.errors)
        if not self.images:
            reasons.append("No tiene imágenes.")
        names = [p.name for p in self.images]
        if len(set(names)) != len(names):
            reasons.append("Hay nombres de imagen repetidos en la secuencia.")
        if self.effective_distance()[0] is None:
            raw = self.telemetry.distance_raw
            shown = "sin dato" if raw is None else f"{raw:g} m"
            reasons.append(f"Distancia al aguijón {shown}: fuera de [{tel.DISTANCE_MIN_M:g}, "
                           f"{tel.DISTANCE_MAX_M:g}] m. Corrígela o marca «sustituir por 4.5 m».")
        return " ".join(reasons) or None

    @property
    def blocked(self) -> bool:
        return self.block_reason() is not None

    def payload(self) -> dict:
        """`droneStandardModel` que se enviará. Solo para secuencias no bloqueadas."""
        distance = self.effective_distance()[0]
        if distance is None or self.telemetry.errors:
            raise ValueError("Secuencia bloqueada: no tiene datos válidos para enviar.")
        return tel.drone_standard_model(self.telemetry, distance)


@dataclass
class UploadPlan:
    inspection_id: int
    turbine: str
    sequences: list[SequencePlan] = field(default_factory=list)
    omitted: list[str] = field(default_factory=list)  # secuencias sin fotos en la carpeta («A/LE»…)

    def get(self, key: tuple[str, str]) -> SequencePlan | None:
        return next((s for s in self.sequences if s.key == key), None)

    @property
    def total_images(self) -> int:
        return sum(len(s.images) for s in self.sequences)


def build_sequences(wtg: WtgFolder, exiftool: Path,
                    reader: Callable[..., dict] = read_exif_batch) -> tuple[list[SequencePlan], list[str]]:
    """Secuencias de la carpeta (orden A/B/C × LE/TE/PS/SS) con la telemetría de su primera imagen.
    Lee el EXIF de las primeras imágenes en una sola pasada de exiftool (lanza lo que lance `reader`)."""
    wanted = [(b, f) for b in BLADES for f in FACES if wtg.blades.get(b, {}).get(f)]
    firsts = [wtg.blades[b][f][0] for b, f in wanted]
    exif = reader(firsts, exiftool) if firsts else {}
    sequences = [SequencePlan(b, f, list(wtg.blades[b][f]), tel.from_exif(exif.get(wtg.blades[b][f][0])))
                 for b, f in wanted]
    return sequences, list(wtg.missing)


def build_sequences_with_excel(wtg: WtgFolder, exiftool: Path, turbine: str, inspection_id: int,
                               reader: Callable[..., dict] = read_exif_batch):
    """Como `build_sequences`, pero (re)genera `{turbina}_inspection_data.xlsx` con el ID de inspección
    ingresado y usa ese Excel como fuente de la telemetría (primera imagen de cada secuencia).

    Si el Excel no se puede escribir: se usa el existente solo si es legible y de esta turbina (con
    aviso de que puede estar desactualizado); si no, el EXIF de la primera imagen.
    Devuelve (secuencias, omitidas, notas [(nivel, texto)])."""
    result, notes = xl.generate_safe(wtg, exiftool, turbine, inspection_id, reader=reader)
    rows = result.rows if result else None
    if rows is None:
        existing = wtg.path / xl.excel_name(turbine)
        if existing.is_file():
            try:
                old = xl.read_rows(existing)
                if old and all(str(r[1]) == turbine for r in old):
                    rows = old
                    notes.append(("warning", f"Se usa el Excel existente {existing.name}: puede estar "
                                             "desactualizado respecto a las fotos."))
            except Exception as exc:
                notes.append(("warning", f"No se pudo leer el Excel existente ({type(exc).__name__}); se usa el EXIF."))
    if rows is None:
        seqs, omitted = build_sequences(wtg, exiftool, reader)
        notes.append(("info", "Telemetría tomada del EXIF de la primera imagen de cada secuencia."))
        return seqs, omitted, notes
    by_seq = xl.sequence_telemetry(rows, wtg)
    seqs = [SequencePlan(b, f, list(wtg.blades[b][f]), by_seq[(b, f)])
            for b in BLADES for f in FACES if wtg.blades.get(b, {}).get(f)]
    if result:
        counts = result.substituted_by_sequence()
        for s in seqs:
            s.substituted_count = counts.get(s.key, 0)
    notes.append(("info", "Telemetría tomada del Excel de Hermes (primera imagen de cada secuencia)."))
    return seqs, list(wtg.missing), notes
