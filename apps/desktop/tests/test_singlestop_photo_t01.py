"""Origen «carpeta de fotos» con el ejemplo real T01: la inspección construida solo con los metadatos de
las fotos (sin mirar su Excel) frente a la que da su Excel (`load_excel_folder`).

Mismas fotos y mismo orden en cada cara; inclinación, alabeo y rumbo a menos de 0,05°, distancia a
menos de 0,005 m y altitud a menos de 0,5 m. Latitud y longitud no se comparan: las del Excel del
ejemplo están anonimizadas. Se imprimen las diferencias máximas medidas.

Requiere la carpeta de ejemplo (NEXUS_SAMPLE_SINGLE_STOP) y exiftool, como `test_singlestop_t01.py`;
si faltan, se omite. La carpeta solo se lee.
"""
import math

import pytest

from nexus_desktop.domain.wtg_folder import BLADES, FACES
from nexus_desktop.singlestop.excel_source import load_excel_folder
from nexus_desktop.singlestop.photo_source import load_photo_folder
from tests.test_singlestop_t01 import EXIFTOOL, SAMPLE

ANGLE_TOL_DEG = 0.05
DISTANCE_TOL_M = 0.005
ALT_TOL_M = 0.5

pytestmark = [
    pytest.mark.slow,
    pytest.mark.skipif(not SAMPLE.is_dir(), reason=f"no existe la carpeta de ejemplo {SAMPLE}"),
    pytest.mark.skipif(not EXIFTOOL.is_file(), reason=f"no existe exiftool {EXIFTOOL}"),
]


def _diff(a, b, circular=False) -> float:
    """|a − b| (en grados con vuelta si `circular`); inf si falta uno de los dos."""
    if a is None or b is None:
        return 0.0 if a is None and b is None else math.inf
    d = abs(a - b)
    return min(d, 360.0 - d) if circular else d


def test_t01_from_photos_matches_its_excel():
    before = sorted(p.name for p in SAMPLE.iterdir())
    photos = load_photo_folder(SAMPLE, EXIFTOOL)
    excel = load_excel_folder(SAMPLE)
    assert sorted(p.name for p in SAMPLE.iterdir()) == before   # no escribe nada

    fields = {"pitch": ("pitch_deg", ANGLE_TOL_DEG, False), "roll": ("roll_deg", ANGLE_TOL_DEG, False),
              "yaw": ("yaw_deg", ANGLE_TOL_DEG, True), "distance": ("distance_m", DISTANCE_TOL_M, False),
              "altitude": ("alt_m", ALT_TOL_M, False)}
    worst = {k: 0.0 for k in fields}
    missing = {k: 0 for k in fields}      # fotos sin el dato en una de las dos
    over = {k: [] for k in fields}
    order_differs, set_differs = [], []
    for blade in BLADES:
        for face in FACES:
            a, b = photos.face(blade, face), excel.face(blade, face)
            if {s.path for s in a} != {s.path for s in b}:
                set_differs.append(f"{blade}/{face}")
                continue
            if [s.path for s in a] != [s.path for s in b]:
                order_differs.append(f"{blade}/{face}")
            by_path = {s.path: s for s in b}
            for x in a:
                y = by_path[x.path]
                for key, (attr, tol, circular) in fields.items():
                    d = _diff(getattr(x, attr), getattr(y, attr), circular)
                    if math.isinf(d):
                        missing[key] += 1
                        over[key].append(x.path.name)
                        continue
                    worst[key] = max(worst[key], d)
                    if d > tol:
                        over[key].append(x.path.name)

    report = [f"T01 fotos frente a Excel: {len(photos.shots)} / {len(excel.shots)} fotos"]
    report += [f"  {k}: diferencia máxima {worst[k]:.4f} (tolerancia {fields[k][1]}), "
               f"{missing[k]} sin dato en una de las dos, {len(over[k])} fuera" for k in fields]
    report.append(f"  caras con otras fotos: {set_differs or 'ninguna'}; con otro orden: {order_differs or 'ninguna'}")
    report += [f"  avisos de la carpeta de fotos: {w}" for w in photos.warnings]
    print("\n".join(report))
    assert len(photos.shots) == len(excel.shots) == 288, "\n".join(report)
    assert not set_differs and not order_differs, "\n".join(report)
    assert not any(over.values()), "\n".join(report)
