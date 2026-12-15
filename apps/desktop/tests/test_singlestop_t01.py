"""Single Stop con el ejemplo real T01: 288 fotos, 12 caras, pala de 82 m.

Lo que se mide es lo que fija el diseño: las 12 caras dan una tira vertical con la punta arriba
y en el sentido correcto; cubren al menos el 90 % de los 82 m en todas las caras y, en los bordes
de ataque (LE, donde el dron recorre la pala entera), quedan a menos de un 2 % de los 82 m.

La unión no deriva: el tramo entre los centros de la primera y la última foto, en píxeles de la
tira y con la escala de la geometría (distancia mediana / focal, no la calibración ajustada a los
metros a la raíz, que saldría igual por construcción), coincide dentro de un 5 % con el recorrido
de los puntos a los que miran las fotos (`gps_path_m`: `geometry.root_distances_from_path`, con el
GPS del EXIF de cada foto vía `reconstruct.positioned_shots`, como en la reconstrucción). En LE, PS
y SS también con el recorrido del dron (`drone_path_m`); en los bordes de salida no, porque al
empezar el dron gira casi sin moverse y lo que miran las fotos recorre 3–4 m más que el dron.

Requiere la carpeta de ejemplo (NEXUS_SAMPLE_SINGLE_STOP) y exiftool (NEXUS_EXIFTOOL, el
incluido con la app, el PATH o NEXUS_EXIFTOOL_SAMPLE); si faltan, se omite. Sin el modelo de
segmentación (NEXUS_MODEL_PATH) la reconstrucción corre sin alinear las fotos con la pala
(`segmenter=None`) y la prueba lo avisa. La carpeta de ejemplo solo se lee: todo se escribe
en una carpeta temporal.
"""
import os
import threading
import warnings
from pathlib import Path

import numpy as np
import pytest

from nexus_desktop import config
from nexus_desktop.domain.exif import read_exif_batch
from nexus_desktop.domain.wtg_folder import BLADES, FACES
from nexus_desktop.hermes.excel import generate_single_stop
from nexus_desktop.singlestop.excel_source import load_excel_folder
from nexus_desktop.singlestop import reconstruct
from nexus_desktop.singlestop.geometry import enu, focal_px, root_distances_from_path
from nexus_desktop.singlestop.reconstruct import positioned_shots, reconstruct_single_stop
from nexus_desktop.vision.stitcher import resize_for_processing

SAMPLE = Path(os.environ.get("NEXUS_SAMPLE_SINGLE_STOP", r"C:\Users\airsc\Documents\Inspeccion Single stop"))
MODEL = Path(os.environ.get(
    "NEXUS_MODEL_PATH", r"C:\Users\airsc\Documents\NEXUS\EXIF\dataset_blades\blade_unet_512.onnx"
))
EXIFTOOL = config.resolve_exiftool() or Path(os.environ.get(
    "NEXUS_EXIFTOOL_SAMPLE", r"C:\Users\airsc\Documents\NEXUS\EXIF\exiftool-13.42_64\exiftool.exe"
))
BLADE_LENGTH_M = 82.0
MIN_COVER = 0.90          # toda cara cubre al menos este tanto de la pala
LE_TOLERANCE = 0.02       # el borde de ataque mide la pala con esta tolerancia
DRONE_FOLLOWS_BLADE = ("LE", "PS", "SS")   # caras donde el dron no gira en el sitio al empezar

pytestmark = [
    pytest.mark.slow,
    pytest.mark.skipif(not SAMPLE.is_dir(), reason=f"no existe la carpeta de ejemplo {SAMPLE}"),
    pytest.mark.skipif(not EXIFTOOL.is_file(), reason=f"no existe exiftool {EXIFTOOL}"),
]


def gps_path_m(shots) -> float:
    """Metros recorridos a lo largo de la pala entre lo que miran la primera y la última foto."""
    roots = root_distances_from_path(shots, BLADE_LENGTH_M, root_to_tip=True)
    return abs(roots[-1] - roots[0])


def drone_path_m(shots) -> float:
    """Metros entre la posición del dron (GPS del EXIF) en la primera y en la última foto."""
    c = enu(shots)
    return float(np.linalg.norm(c[-1] - c[0]))


def geometric_mm_per_px(shots, exif) -> float:
    """mm por píxel de la foto reducida a la distancia mediana de la cara: la escala de la geometría,
    sin la calibración por metros a la raíz (como `reconstruct` la usa para su control BAD_SCALE)."""
    meta = exif[shots[0].path]
    w, h = int(meta["ImageWidth"]), int(meta["ImageHeight"])
    focal_mm, sensor_mm = reconstruct._camera([meta], (w, h))
    reduced_w = resize_for_processing(np.zeros((h, w), np.uint8)).shape[1]
    distances = [s.distance_m for s in shots if s.distance_m is not None and s.distance_m > 0]
    return 1000.0 * float(np.median(distances)) / focal_px(reduced_w, focal_mm, sensor_mm)


@pytest.fixture(scope="module")
def insp():
    return load_excel_folder(SAMPLE)


@pytest.fixture(scope="module")
def exif(insp):
    return read_exif_batch([s.path for s in insp.shots], EXIFTOOL)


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
def test_t01_strip_is_vertical_tip_up_and_covers_the_blade(blade, face, insp, exif, reconstruction):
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
    located = positioned_shots(insp.face(s.blade, s.face), exif)
    look_m = gps_path_m(located)
    drone_m = drone_path_m(located)
    # la unión no deriva: el tramo en píxeles, con la escala de la geometría (no la ajustada a los
    # metros a la raíz, que saldría igual por construcción), mide lo que recorren los puntos que miran
    geo_m = abs(ys[0] - ys[-1]) * geometric_mm_per_px(located, exif) / 1000
    detail = (f"{blade}/{face}: tira {span_m:.2f} m (calibrada), {geo_m:.2f} m (escala geométrica); "
              f"puntos que miran las fotos {look_m:.2f} m, dron {drone_m:.2f} m")
    assert geo_m == pytest.approx(look_m, rel=0.05), detail
    if face in DRONE_FOLLOWS_BLADE:                                       # sin giro en el sitio
        assert geo_m == pytest.approx(drone_m, rel=0.05), detail
    assert span_m >= BLADE_LENGTH_M * MIN_COVER, detail                   # las fotos cubren la pala de 82 m
    if face == "LE":
        assert span_m == pytest.approx(BLADE_LENGTH_M, rel=LE_TOLERANCE), detail


def test_t01_excel_is_kept_and_no_new_one_is_written(insp):
    before = sorted(p.name for p in SAMPLE.iterdir())
    assert generate_single_stop(insp, EXIFTOOL, "T01") is None
    assert sorted(p.name for p in SAMPLE.iterdir()) == before
