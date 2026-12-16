"""Modelo de una inspección Single Stop: fotos con pala, cara, posición y orientación (puro, sin E/S)."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from nexus_desktop.domain.wtg_folder import BLADES, FACES

METHOD_STANDARD, METHOD_SINGLE_STOP = "standard", "single_stop"
SOURCE_NEXUS, SOURCE_EXCEL, SOURCE_PHOTOS = "nexus_app", "excel_folder", "photo_folder"
DIST_MEASURED, DIST_PLANNED = "measured", "planned"


@dataclass
class Shot:
    path: Path
    blade: str                 # A | B | C
    face: str                  # LE | TE | PS | SS
    order: int                 # orden de captura dentro de la cara (0..n-1)
    lat: float | None
    lon: float | None
    alt_m: float | None
    yaw_deg: float | None      # rumbo de la cámara, 0 = norte, horario
    pitch_deg: float | None    # inclinación de la cámara, negativo = hacia abajo
    distance_m: float | None   # distancia a la pala
    distance_kind: str | None  # DIST_MEASURED | DIST_PLANNED
    root_m: float | None       # metros a la raíz (None en la carpeta con Excel o de fotos hasta calcularlo)
    doubtful: str | None = None  # motivo si la asignación es dudosa
    roll_deg: float | None = None  # alabeo de la cámara, positivo = horario (Excel o fotos; Nexus App: sin dato)


@dataclass
class SingleStopInspection:
    folder: Path
    source: str                          # SOURCE_NEXUS | SOURCE_EXCEL | SOURCE_PHOTOS
    turbine: str
    blade_length_m: float | None
    shots: list[Shot]
    warnings: list[str] = field(default_factory=list)

    def face(self, blade: str, face: str) -> list[Shot]:
        """Fotos de una cara, ordenadas por `order`."""
        return sorted((s for s in self.shots if s.blade == blade and s.face == face),
                      key=lambda s: s.order)

    def faces(self) -> list[tuple[str, str]]:
        """Caras presentes, en orden BLADES × FACES."""
        present = {(s.blade, s.face) for s in self.shots}
        return [(b, f) for b in BLADES for f in FACES if (b, f) in present]
