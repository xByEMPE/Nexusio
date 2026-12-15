"""Single Stop con el ejemplo real T01: 288 fotos, 12 caras, pala de 82 m.

Lo que se mide es lo que fija el diseño: las 12 caras dan una tira vertical con la punta arriba
y en el sentido correcto; el recorrido unido entre la primera y la última foto coincide con el
del dron dentro de un 5 % (el ajuste fino no deriva) y cubre al menos el 95 % de los 82 m.

El recorrido del dron (`gps_path_m`) es el que usa la calibración: el desplazamiento acumulado
proyectado sobre el eje raíz→punta (`geometry.root_distances_from_path`).

Requiere la carpeta de ejemplo (NEXUS_SAMPLE_SINGLE_STOP) y exiftool (NEXUS_EXIFTOOL, el
incluido con la app, el PATH o NEXUS_EXIFTOOL_SAMPLE); si faltan, se omite. Sin el modelo de
segmentación (NEXUS_MODEL_PATH) la reconstrucción corre sin recorte a la banda de la pala
(`segmenter=None`) y la prueba lo avisa. La carpeta de ejemplo solo se lee: todo se escribe
en una carpeta temporal.
"""
import os
import threading
import warnings
from pathlib import Path

import pytest

from nexus_desktop import config
from nexus_desktop.domain.wtg_folder import BLADES, FACES
from nexus_desktop.hermes.excel import generate_single_stop
from nexus_desktop.singlestop.excel_source import load_excel_folder
from nexus_desktop.singlestop.geometry import root_distances_from_path
from nexus_desktop.singlestop.reconstruct import reconstruct_single_stop

SAMPLE = Path(os.environ.get("NEXUS_SAMPLE_SINGLE_STOP", r"C:\Users\airsc\Documents\Inspeccion Single stop"))
MODEL = Path(os.environ.get(
    "NEXUS_MODEL_PATH", r"C:\Users\airsc\Documents\NEXUS\EXIF\dataset_blades\blade_unet_512.onnx"
))
EXIFTOOL = config.resolve_exiftool() or Path(os.environ.get(
    "NEXUS_EXIFTOOL_SAMPLE", r"C:\Users\airsc\Documents\NEXUS\EXIF\exiftool-13.42_64\exiftool.exe"
))
BLADE_LENGTH_M = 82.0

pytestmark = [
    pytest.mark.slow,
    pytest.mark.skipif(not SAMPLE.is_dir(), reason=f"no existe la carpeta de ejemplo {SAMPLE}"),
    pytest.mark.skipif(not EXIFTOOL.is_file(), reason=f"no existe exiftool {EXIFTOOL}"),
]


def gps_path_m(shots) -> float:
    """Metros recorridos por el dron a lo largo de la pala entre la primera y la última foto."""
    roots = root_distances_from_path(shots, BLADE_LENGTH_M, root_to_tip=True)
    return abs(roots[-1] - roots[0])


@pytest.fixture(scope="module")
def insp():
    return load_excel_folder(SAMPLE)


@pytest.fixture(scope="module")
def segmenter_or_none():
    """El modelo real si está; si no, None (sin recorte). Avisa del modo con el que se corre."""
    try:
        import onnxruntime  # noqa: F401
    except ImportError:
        warnings.warn("T01: sin onnxruntime, reconstrucción SIN modelo de segmentación (segmenter=None)")
        return None
    if not MODEL.is_file():
        warnings.warn(f"T01: no existe el modelo {MODEL}, reconstrucción SIN segmentación (segmenter=None)")
        return None
    from nexus_desktop.vision.segmenter import BladeSegmenter
    warnings.warn(f"T01: reconstrucción CON el modelo de segmentación {MODEL.name}")
    return BladeSegmenter(MODEL)


@pytest.fixture(scope="module")
def reconstruction(insp, segmenter_or_none, tmp_path_factory):
    """Una sola reconstrucción de las 12 caras -> (resultados por cara, mensajes del proceso)."""
    messages: list[str] = []

    def log(message, _fraction):
        messages.append(message)

    res = reconstruct_single_stop(insp, BLADE_LENGTH_M, segmenter_or_none, EXIFTOOL,
                                  tmp_path_factory.mktemp("t01"), log, threading.Event())
    return {(s.blade, s.face): s for s in res}, messages


def test_t01_loads_288_photos_in_12_faces(insp):
    assert len(insp.shots) == 288 and len(insp.faces()) == 12 \
        and all(len(insp.face(b, f)) == 24 for b, f in insp.faces())


def test_t01_produces_12_strips(reconstruction):
    res, messages = reconstruction
    missing = [m for m in messages if m.startswith("No se pudo unir")]
    assert len(res) == 12, missing


@pytest.mark.parametrize("blade,face", [(b, f) for b in BLADES for f in FACES])
def test_t01_strip_is_vertical_tip_up_and_covers_the_blade(blade, face, insp, reconstruction):
    res, _messages = reconstruction
    assert (blade, face) in res, f"{blade}/{face} sin tira"
    s = res[(blade, face)]
    assert s.height_px > 3 * s.width_px                                   # vertical
    cal = s.calibration
    assert cal["tip_row_px"] < cal["root_row_px"]                         # punta arriba
    ys = [c["center_y_global"] for c in s.chord["image_centers"]]
    first_is_root = s.face in ("LE", "TE")
    assert (ys[0] > ys[-1]) == first_is_root                              # sentido correcto
    span_m = abs(ys[0] - ys[-1]) * s.chord["scale_to_strip"] * cal["mm_per_px"] / 1000
    gps_m = gps_path_m(insp.face(s.blade, s.face))
    assert span_m == pytest.approx(gps_m, rel=0.05)                       # el ajuste fino no deriva
    assert span_m >= BLADE_LENGTH_M * 0.95, (                             # las fotos cubren la pala de 82 m
        f"{blade}/{face}: tira {span_m:.2f} m, dron {gps_m:.2f} m, mínimo {BLADE_LENGTH_M * 0.95:.2f} m")


def test_t01_excel_is_kept_and_no_new_one_is_written(insp):
    before = sorted(p.name for p in SAMPLE.iterdir())
    assert generate_single_stop(insp, EXIFTOOL, "T01") is None
    assert sorted(p.name for p in SAMPLE.iterdir()) == before
