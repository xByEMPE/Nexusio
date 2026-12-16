"""Origen «carpeta de fotos» con el ejemplo real T01 (Zenmuse P1, fotos renombradas y Excel hecho fuera).

Las fotos del ejemplo no traen la orientación de la cámara (283 de 288 sin inclinación ni rumbo) ni la
distancia del láser (el P1 no tiene), así que sus valores no pueden coincidir con los del Excel y no se
comparan. Lo que sí vale y se comprueba:
(a) leyendo solo las fotos (`read_photo_shots`, sin las comprobaciones de si sirven), cada cara tiene las
    mismas fotos y en el mismo orden (hora de captura) que con su Excel (`load_excel_folder`);
(b) la carga pública de la carpeta de fotos (`load_photo_folder`, que no mira el Excel) la rechaza con el
    mensaje de fotos sin orientación de la cámara, con los recuentos y la cámara.

Requiere la carpeta de ejemplo y exiftool, como `test_singlestop_t01.py` (misma búsqueda de la carpeta);
si faltan, se omite. La carpeta solo se lee.
"""
import re

import pytest

from nexus_desktop.domain.wtg_folder import BLADES, FACES
from nexus_desktop.singlestop.excel_source import SourceError, load_excel_folder
from nexus_desktop.singlestop.photo_source import load_photo_folder, read_photo_shots
from tests.test_singlestop_t01 import EXIFTOOL, SAMPLE, SAMPLE_CONFIGURED

pytestmark = [
    pytest.mark.slow,
    pytest.mark.skipif(SAMPLE is None, reason=f"no hay carpeta de ejemplo con palas A, B y C en {SAMPLE_CONFIGURED}"),
    pytest.mark.skipif(not EXIFTOOL.is_file(), reason=f"no existe exiftool {EXIFTOOL}"),
]


def _listing():
    return sorted(str(p.relative_to(SAMPLE)) for p in SAMPLE.rglob("*"))


def test_t01_photo_order_matches_its_excel():
    before = _listing()
    shots, _exif = read_photo_shots(SAMPLE, EXIFTOOL)
    excel = load_excel_folder(SAMPLE)
    assert _listing() == before   # no escribe nada
    assert len(shots) == len(excel.shots) == 288
    differs = []
    for blade in BLADES:
        for face in FACES:
            mine = [s.path for s in sorted((s for s in shots if (s.blade, s.face) == (blade, face)),
                                           key=lambda s: s.order)]
            theirs = [s.path for s in excel.face(blade, face)]
            if mine != theirs:
                differs.append(f"{blade}/{face}: {[p.name for p in mine]} != {[p.name for p in theirs]}")
    assert not differs, "\n".join(differs)


def test_t01_photo_folder_is_refused_for_missing_camera_orientation():
    before = _listing()
    with pytest.raises(SourceError) as e:
        load_photo_folder(SAMPLE, EXIFTOOL)
    assert _listing() == before
    text = str(e.value)
    print(text)
    m = re.search(r"(\d+) de (\d+) fotos no traen la orientación de la cámara", text)
    assert m and int(m.group(2)) == 288 and int(m.group(1)) * 2 > 288, text
    assert "(cámara: ZenmuseP1)" in text and "Importar de Nexus App" in text and "Excel" in text
