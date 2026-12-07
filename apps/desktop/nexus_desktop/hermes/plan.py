"""Plan de subida a Hermes desde la carpeta de un WTG (módulo sin Tk).

Un plan es una lista de secuencias (pala × lado) con sus imágenes y la telemetría que se enviará,
tomada de CADA imagen (la tabla muestra la de la primera). Las secuencias con datos que Hermes
rechazaría (GPS inválido, distancia ausente, 0 o mayor a 7 m…) quedan BLOQUEADAS con su motivo, hasta que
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
    """Distancia manual en metros (acepta coma decimal). ValueError si no es número o no cumple 0 < d <= 7."""
    try:
        value = float((text or "").strip().replace(",", "."))
    except ValueError:
        raise ValueError("Escribe la distancia como un número en metros, p. ej. 4.5.") from None
    if not tel.in_range(value):
        raise ValueError(f"La distancia debe ser mayor a 0 y hasta {tel.DISTANCE_MAX_M:g} m.")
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
    by_image: dict[str, Telemetry] = field(default_factory=dict)  # telemetría por nombre de imagen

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

    def image_telemetry(self, name: str) -> Telemetry | None:
        """Telemetría de una imagen; si el plan no trae datos por imagen, la de la secuencia."""
        return self.by_image.get(name) if self.by_image else self.telemetry

    def fix_value(self) -> float | None:
        """Distancia que el usuario decidió para las imágenes sin distancia válida (None: no decidió)."""
        if self.distance_override is not None:
            return self.distance_override
        return tel.DEFAULT_DISTANCE_M if self.substitute_default else None

    @property
    def needs_distance(self) -> bool:
        return any((t := self.image_telemetry(p.name)) is not None and not t.distance_ok for p in self.images)

    def block_reason(self) -> str | None:
        """Por qué no se puede subir esta secuencia (None si se puede)."""
        reasons = list(self.telemetry.errors)
        if not self.images:
            reasons.append("No tiene imágenes.")
        names = [p.name for p in self.images]
        if len(set(names)) != len(names):
            reasons.append("Hay nombres de imagen repetidos en la secuencia.")
        bad = [p.name for p in self.images
               if (t := self.image_telemetry(p.name)) is None or t.errors]
        if bad and self.by_image:
            reasons.append(f"{len(bad)} imagen(es) sin GPS, altitud o fila válida (p. ej. {bad[0]}).")
        if self.effective_distance()[0] is None:
            raw = self.telemetry.distance_raw
            shown = "sin dato" if raw is None else f"{raw:g} m"
            reasons.append(f"Distancia al aguijón {shown}: no válida (debe ser mayor a 0 y hasta "
                           f"{tel.DISTANCE_MAX_M:g} m). Corrígela o marca «sustituir por 4.5 m».")
        elif self.needs_distance and self.fix_value() is None:
            reasons.append(f"Hay imágenes sin distancia válida (mayor a 0 y hasta {tel.DISTANCE_MAX_M:g} m). "
                           "Escribe una distancia o marca «sustituir por 4.5 m».")
        return " ".join(reasons) or None

    @property
    def blocked(self) -> bool:
        return self.block_reason() is not None

    def payload(self) -> dict:
        """Cuerpo `Sequence` de la API v2 de Hermes: lado, dirección y una entrada por imagen con su
        `droneStandardModel`. Solo para secuencias no bloqueadas."""
        if self.blocked:
            raise ValueError("Secuencia bloqueada: no tiene datos válidos para enviar.")
        images = []
        for order, path in enumerate(self.images, start=1):
            t = self.image_telemetry(path.name)
            distance = t.distance_raw if t.distance_ok else self.fix_value()
            images.append({"imageFileName": path.name, "order": order,
                           "droneStandardModel": tel.drone_standard_model(t, distance)})
        return {"bladeSide": self.side, "sequenceDirection": xl.SIDE_DIRECTION[self.face], "images": images}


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
    """Secuencias de la carpeta (orden A/B/C × LE/TE/PS/SS) con la telemetría de cada imagen.
    Lee el EXIF de todas las imágenes en una sola pasada de exiftool (lanza lo que lance `reader`)."""
    wanted = [(b, f) for b in BLADES for f in FACES if wtg.blades.get(b, {}).get(f)]
    paths = [p for b, f in wanted for p in wtg.blades[b][f]]
    exif = reader(paths, exiftool) if paths else {}
    sequences = []
    for b, f in wanted:
        images = list(wtg.blades[b][f])
        by_image = {p.name: tel.from_exif(exif.get(p)) for p in images}
        sequences.append(SequencePlan(b, f, images, by_image[images[0].name], by_image=by_image))
    return sequences, list(wtg.missing)


def build_sequences_with_excel(wtg: WtgFolder, exiftool: Path, turbine: str, inspection_id: int,
                               reader: Callable[..., dict] = read_exif_batch):
    """Como `build_sequences`, pero el Excel `{turbina}_inspection_data.xlsx` es la ÚNICA fuente de la
    telemetría (cada imagen) y queda con el ID de inspección ingresado.

    - Si el Excel existe: se ACTUALIZA EN SITIO solo su columna InspectionId (no se regenera: así los
      valores aleatorios del blindado siguen siendo exactamente los que se envían a Hermes).
    - Si no existe (o no es legible): se genera con ese ID.
    - Si no se puede escribir (p. ej. abierto en Excel) lanza `excel.ExcelWriteError`: no se sube con un
      Excel sin actualizar; la pantalla ofrece reintentar.
    - Si el Excel no existe y el EXIF no se puede leer, se usa el EXIF de cada imagen (con aviso).
    Devuelve (secuencias, omitidas, notas [(nivel, texto)])."""
    target = Path(wtg.path) / xl.excel_name(turbine)
    notes: list[tuple[str, str]] = []
    rows = result = None
    if target.is_file():
        try:
            count = xl.update_workbook(target, inspection_id=inspection_id)
            rows = xl.read_rows(target)
            notes.append(("success", f"Excel actualizado con InspectionId {inspection_id} ({count} filas)."))
        except xl.ExcelWriteError:
            raise
        except Exception as exc:
            notes.append(("warning", f"El Excel existente no se pudo leer ({type(exc).__name__}); se genera de nuevo."))
    if rows is None:
        try:
            result = xl.generate(wtg, exiftool, turbine, inspection_id, reader=reader)
            rows = result.rows
            notes += xl.result_notes(result)
            notes.append(("success", f"Excel generado con InspectionId {inspection_id} ({len(rows)} filas)."))
        except xl.ExcelWriteError:
            raise
        except Exception as exc:
            notes.append(("warning", f"No se pudo generar el Excel ({type(exc).__name__}: {exc}); la telemetría "
                                     "sale del EXIF de cada imagen."))
    if rows is None:
        seqs, omitted = build_sequences(wtg, exiftool, reader)
        return seqs, omitted, notes
    by_seq = xl.sequence_telemetry(rows, wtg)
    by_image = xl.image_telemetry(rows)
    seqs = [SequencePlan(b, f, list(wtg.blades[b][f]), by_seq[(b, f)], by_image=by_image.get((b, f), {}))
            for b in BLADES for f in FACES if wtg.blades.get(b, {}).get(f)]
    if result:
        counts = result.substituted_by_sequence()
        for s in seqs:
            s.substituted_count = counts.get(s.key, 0)
    notes.append(("info", "Telemetría tomada del Excel de Hermes (primera imagen de cada secuencia)."))
    return seqs, list(wtg.missing), notes
