"""Plan de subida a Hermes desde la carpeta de un WTG (módulo sin Tk).

Un plan es una lista de secuencias (pala × lado) con sus imágenes y la telemetría que se enviará,
tomada de CADA imagen (la tabla muestra la de la primera). Las secuencias con datos que Hermes
rechazaría (GPS inválido, distancia ausente, 0 o mayor a 7 m…) quedan BLOQUEADAS con su motivo, hasta que
el usuario corrija la distancia a mano o elija explícitamente sustituirla por 4.5 m.

Single Stop (método que elige el técnico en la pantalla; `stored_method` lo preselecciona) fotografía a 9-12 m: sus distancias valen si
0 < d <= 30 m, se envían tal cual y nunca se sustituyen; solo la corrección manual cubre las que faltan.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from nexus_desktop.domain.exif import read_exif_batch
from nexus_desktop.domain.wtg_folder import BLADES, FACES, WtgFolder
from nexus_desktop.hermes import excel as xl
from nexus_desktop.hermes import telemetry as tel
from nexus_desktop.hermes.telemetry import Telemetry
from nexus_desktop.singlestop.excel_source import (
    SourceError, _is_standard, excel_shots, find_excel, has_geometry, read_rows)
from nexus_desktop.singlestop.model import METHOD_SINGLE_STOP, METHOD_STANDARD
from nexus_desktop.singlestop.organize import SIDECAR, load_inspection
from nexus_desktop.singlestop.photo_source import read_photo_shots
from nexus_desktop.storage import ready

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


def parse_distance(text: str, max_m: float = tel.DISTANCE_MAX_M) -> float:
    """Distancia manual en metros (acepta coma decimal). ValueError si no es número o no cumple 0 < d <= max_m
    (7 m; 30 m en Single Stop)."""
    try:
        value = float((text or "").strip().replace(",", "."))
    except ValueError:
        raise ValueError("Escribe la distancia como un número en metros, p. ej. 4.5.") from None
    if not tel.in_range(value, max_m):
        raise ValueError(f"La distancia debe ser mayor a 0 y hasta {max_m:g} m.")
    return value


def distance_max(method: str) -> float:
    """Tope de la distancia válida según el método: 7 m (Standard) o 30 m (Single Stop)."""
    return tel.SINGLE_STOP_DISTANCE_MAX_M if method == METHOD_SINGLE_STOP else tel.DISTANCE_MAX_M


# --- método de la carpeta -------------------------------------------------------------------

METHOD_NAMES = {METHOD_STANDARD: "Standard", METHOD_SINGLE_STOP: "Single Stop"}
WHY_APP = "del procesamiento de esta carpeta"
WHY_READY = "según el archivo «lista para subir» de la carpeta"
WHY_SIDECAR = "según el archivo de Nexus App de la carpeta"
WHY_SUMMARY = "según el resumen de la reconstrucción"


def _read_json(path: Path | None) -> dict | None:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8")) if path is not None else None
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _ready_method(folder: Path) -> str | None:
    """Método del archivo «lista para subir» (los anteriores a Single Stop no lo traen: Standard)."""
    data = _read_json(ready.find_file(folder))
    method = data.get("method", METHOD_STANDARD) if data is not None else None
    return method if method in METHOD_NAMES else None


def _summary_method(folder: Path) -> str | None:
    """Método del resumen `{turbina}_reconstruction.json` si lo registra (solo el de Single Stop lo hace)."""
    exact = folder / f"{folder.name.replace(' ', '')}_reconstruction.json"
    try:
        found = [exact] if exact.is_file() else sorted(p for p in folder.glob("*_reconstruction.json") if p.is_file())
    except OSError:
        return None
    data = _read_json(found[0]) if len(found) == 1 else None
    method = data.get("method") if data is not None else None
    return method if method in METHOD_NAMES else None


def stored_method(folder: Path, app_method: str | None = None) -> tuple[str, str] | None:
    """(método, de dónde sale) ya guardado para la carpeta, para preseleccionarlo; None si no hay ninguno
    (carpeta que esta app nunca procesó: el técnico elige). El método no se adivina. Orden:
    1. `app_method`: el del procesamiento que acaba de hacer la app con esta carpeta.
    2. El archivo «lista para subir» (`storage/ready.py`, guarda el método).
    3. `_single_stop.json` (importación de Nexus App: siempre Single Stop) o el resumen
       `{turbina}_reconstruction.json` si registra el método."""
    if app_method in METHOD_NAMES:
        return app_method, WHY_APP
    folder = Path(folder)
    method = _ready_method(folder)
    if method:
        return method, WHY_READY
    if (folder / SIDECAR).is_file():
        return METHOD_SINGLE_STOP, WHY_SIDECAR
    method = _summary_method(folder)
    return (method, WHY_SUMMARY) if method else None


def method_hint(folder: Path, exiftool: Path | None = None, reader: Callable[..., dict] | None = None) -> str | None:
    """A qué método SE PARECE la carpeta, solo como pista para el técnico (nunca elige): la regla
    geométrica de la importación (`_is_standard`) sobre las filas del Excel de la inspección o, sin
    Excel, sobre los metadatos de las fotos. None si no se puede leer o no hay posiciones distintas."""
    folder = Path(folder)
    try:
        excel = find_excel(folder)
        if excel is not None:
            shots = excel_shots(folder, read_rows(excel))[0]
        elif exiftool is not None:
            shots = read_photo_shots(folder, exiftool, reader or read_exif_batch)[0]
        else:
            return None
    except Exception:  # metadatos ilegibles: no hay pista
        return None
    if not shots or not has_geometry(shots):
        return None
    return METHOD_STANDARD if _is_standard(shots) else METHOD_SINGLE_STOP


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
    method: str = METHOD_STANDARD            # Single Stop: distancias hasta 30 m y sin sustitución

    @property
    def key(self) -> tuple[str, str]:
        return (self.blade, self.face)

    @property
    def side(self) -> str:
        return SIDE_NAMES[self.face]

    @property
    def label(self) -> str:
        return f"Pala {self.blade} · {self.face}"

    @property
    def single_stop(self) -> bool:
        return self.method == METHOD_SINGLE_STOP

    @property
    def distance_max(self) -> float:
        return distance_max(self.method)

    def _distance_ok(self, t: Telemetry) -> bool:
        return tel.in_range(t.distance_raw, self.distance_max)

    def effective_distance(self) -> tuple[float | None, str]:
        """(distancia que se enviaría, origen: «exif», «manual» o «sustituida»)."""
        if self.distance_override is not None:
            return self.distance_override, "manual"
        if self._distance_ok(self.telemetry):
            return self.telemetry.distance_raw, "exif"
        if self.substitute_default and not self.single_stop:
            return tel.DEFAULT_DISTANCE_M, "sustituida"
        return None, "falta"

    def image_telemetry(self, name: str) -> Telemetry | None:
        """Telemetría de una imagen; si el plan no trae datos por imagen, la de la secuencia."""
        return self.by_image.get(name) if self.by_image else self.telemetry

    def fix_value(self) -> float | None:
        """Distancia que el usuario decidió para las imágenes sin distancia válida (None: no decidió)."""
        if self.distance_override is not None:
            return self.distance_override
        return tel.DEFAULT_DISTANCE_M if self.substitute_default and not self.single_stop else None

    @property
    def needs_distance(self) -> bool:
        return any((t := self.image_telemetry(p.name)) is not None and not self._distance_ok(t) for p in self.images)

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
        if bad and self.single_stop:
            reasons = [r for r in reasons if not r.startswith(("Sin altitud", "GPS no válido"))]
            reasons.append(self._single_stop_bad_photos(bad))
        elif bad and self.by_image:
            reasons.append(f"{len(bad)} imagen(es) sin GPS, altitud o fila válida (p. ej. {bad[0]}).")
        if self.effective_distance()[0] is None:
            raw = self.telemetry.distance_raw
            shown = "sin dato" if raw is None else f"{raw:g} m"
            fix = "Corrígela a mano (Single Stop no sustituye)." if self.single_stop else \
                "Corrígela o marca «sustituir por 4.5 m»."
            reasons.append(f"Distancia al aguijón {shown}: no válida (debe ser mayor a 0 y hasta "
                           f"{self.distance_max:g} m). {fix}")
        elif self.needs_distance and self.fix_value() is None:
            fix = "Escribe una distancia (Single Stop no sustituye)." if self.single_stop else \
                "Escribe una distancia o marca «sustituir por 4.5 m»."
            reasons.append(f"Hay imágenes sin distancia válida (mayor a 0 y hasta {self.distance_max:g} m). {fix}")
        return " ".join(reasons) or None

    def _single_stop_bad_photos(self, bad: list[str]) -> str:
        """Motivo y salida para las fotos Single Stop sin posición enviable. Una foto con GPS y sin altitud es
        la que perdió la altitud porque usaba otra referencia (GPS o relativa al despegue) que el resto de su
        cara: no se envía una altitud con otra referencia. La pantalla no corrige la altitud a mano."""
        no_alt = [n for n in bad if (t := self.image_telemetry(n)) is not None and t.lat is not None and t.alt is None]
        rest = [n for n in bad if n not in no_alt]
        parts = []
        if no_alt:
            parts.append(f"{len(no_alt)} foto(s) sin altitud (p. ej. {no_alt[0]}): su altitud usaba otra referencia "
                         "(GPS o relativa al despegue) que el resto de la cara y no se envía mezclada.")
        if rest:
            parts.append(f"{len(rest)} foto(s) sin GPS o sin fila en el Excel (p. ej. {rest[0]}).")
        parts.append("Saca esas fotos de la carpeta de la cara (o vuelve a tomarlas) y repite la vista previa; "
                     "aquí no se corrige la altitud ni el GPS a mano. Si no, la secuencia se omite al subir.")
        return " ".join(parts)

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
            distance = t.distance_raw if self._distance_ok(t) else self.fix_value()
            images.append({"imageFileName": path.name, "order": order,
                           "droneStandardModel": tel.drone_standard_model(t, distance)})
        return {"bladeSide": self.side, "sequenceDirection": xl.SIDE_DIRECTION[self.face], "images": images}


@dataclass
class UploadPlan:
    inspection_id: int
    turbine: str
    sequences: list[SequencePlan] = field(default_factory=list)
    omitted: list[str] = field(default_factory=list)  # secuencias sin fotos en la carpeta («A/LE»…)
    method: str = METHOD_STANDARD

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
    notes.append(("info", "Telemetría tomada del Excel de Hermes (cada imagen)."))
    return seqs, list(wtg.missing), notes


LOOKS_SUBSTITUTED = ("Todas las distancias del Excel están entre 4 y 5 m: parecen sustituidas por una versión "
                     "anterior de esta pantalla, no medidas. Vuelve a procesar la carpeta para recuperar las "
                     "distancias reales antes de subir.")
SUBSTITUTED_RANGE_M = (4.0, 5.0)


def looks_substituted(rows) -> bool:
    """¿Todas las distancias del Excel Single Stop están en [4, 5] m? Es la huella del blindado de Standard
    aplicado por versiones anteriores de la subida (Single Stop vuela a 9-12 m). Solo sirve para avisar."""
    lo, hi = SUBSTITUTED_RANGE_M
    values = [r[12] for r in rows]
    return bool(values) and all(isinstance(v, (int, float)) and lo <= v <= hi for v in values)


OTHER_EXCEL = ("La carpeta ya tiene el Excel de la inspección «{found}», pero con la turbina «{turbine}» se "
               "esperaba «{expected}». Escribe el nombre de turbina de ese Excel.")


def build_sequences_single_stop(wtg: WtgFolder, exiftool: Path, turbine: str, inspection_id: int,
                                reader: Callable[..., dict] | None = None):
    """Como `build_sequences_with_excel`, para una carpeta Single Stop:

    - Si el Excel `{turbina}_inspection_data.xlsx` existe: solo se actualiza su InspectionId (sus distancias
      reales de 9-12 m no se tocan) y es la fuente de la telemetría.
    - Si no existe (o no es legible): se escribe el Excel Single Stop (`generate_single_stop` sobre la
      inspección de `load_inspection`: distancias reales, celdas vacías para los ángulos que faltan), NUNCA
      el de Standard con valores aleatorios. Si la inspección no se puede leer (p. ej. fotos sin
      orientación) se lanza `SourceError` con el motivo, sin escribir nada.
    - Distancia válida: 0 < d <= 30 m; no hay sustitución (solo la corrección manual).
    Devuelve (secuencias, omitidas, notas [(nivel, texto)])."""
    reader = reader or read_exif_batch
    max_m = tel.SINGLE_STOP_DISTANCE_MAX_M
    target = Path(wtg.path) / xl.excel_name(turbine)
    notes: list[tuple[str, str]] = []
    rows = None
    if target.is_file():
        try:
            count = xl.update_workbook(target, inspection_id=inspection_id)
            rows = xl.read_rows(target)
            notes.append(("success", f"Excel actualizado con InspectionId {inspection_id} ({count} filas)."))
            if looks_substituted(rows):
                notes.append(("warning", LOOKS_SUBSTITUTED))
        except xl.ExcelWriteError:
            raise
        except Exception as exc:
            notes.append(("warning", f"El Excel existente no se pudo leer ({type(exc).__name__}); se genera de nuevo."))
    if rows is None:
        inspection = load_inspection(wtg.path, exiftool=exiftool, exif_reader=reader)
        result = xl.generate_single_stop(inspection, exiftool, turbine, inspection_id, reader=reader)
        if result is None:  # origen Excel: hay otro Excel de inspección con otro nombre
            found = find_excel(wtg.path)
            raise SourceError(OTHER_EXCEL.format(found=found.name if found else "?", turbine=turbine,
                                                 expected=target.name))
        rows = result.rows
        notes += xl.result_notes(result)
        notes.append(("success", f"Excel Single Stop generado con InspectionId {inspection_id} ({len(rows)} filas)."))
    by_seq = xl.sequence_telemetry(rows, wtg, max_distance=max_m)
    by_image = xl.image_telemetry(rows, max_distance=max_m)
    seqs = [SequencePlan(b, f, list(wtg.blades[b][f]), by_seq[(b, f)], by_image=by_image.get((b, f), {}),
                         method=METHOD_SINGLE_STOP)
            for b in BLADES for f in FACES if wtg.blades.get(b, {}).get(f)]
    notes.append(("info", f"Single Stop: distancias reales de hasta {max_m:g} m, sin sustitución. Telemetría "
                          "tomada del Excel de Hermes (cada imagen)."))
    return seqs, list(wtg.missing), notes
