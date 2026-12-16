"""Pruebas de la reconstrucción Single Stop: todas las caras -> SectionResult (escena sintética)."""
import hashlib
import json
import math
import re
import threading
from dataclasses import replace
from pathlib import Path

import cv2
import numpy as np
import pytest

from nexus_desktop.domain.reconstruction import PhotoResult, SectionResult, load_image
from nexus_desktop.singlestop.anchor import AnchorError
from nexus_desktop.singlestop.geometry import EARTH_RADIUS_M, PhotoAxis, root_distances_from_path
from nexus_desktop.singlestop.model import (
    DIST_MEASURED, DIST_PLANNED, SOURCE_EXCEL, SOURCE_NEXUS, Shot, SingleStopInspection,
)
from nexus_desktop.singlestop import reconstruct as rc
from nexus_desktop.singlestop.reconstruct import reanchor, reconstruct_single_stop, sensor_width_mm
from nexus_desktop.singlestop.stitch import rotate_image
from tests.singlestop_helpers import SCENE, VIEW_H, VIEW_W, views

EXIFTOOL = Path("exiftool.exe")       # el lector de EXIF es falso: nunca se ejecuta
L = 82.0
FOCAL, F35 = 8.8, 24.0
# la focal equivalente a 35 mm va por la diagonal (43,27 mm); el ancho sale del formato 4:3
SENSOR = FOCAL * 43.2666 / F35 * VIEW_W / math.hypot(VIEW_W, VIEW_H)   # 12,69 mm
DIST = 10.0
LAT0, LON0, ALT0 = 40.0, -3.0, 60.0
M_PER_PX = DIST * SENSOR / (VIEW_W * FOCAL)   # metros de pala por píxel de la vista (0,0375)
NO_POSITION = "No se pudo unir {}/{}: las fotos no traen posición suficiente."
EXCEL_WARNING = "Posición en la pala estimada con el recorrido del dron (sin dato de la app)."


def write_jpg(path: Path, img: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 95])
    assert ok
    buf.tofile(str(path))


def make_face(folder: Path, blade: str, face: str, n=6, step=200, angle=0.0, root0=10.0,
              upscale=1, with_root=True) -> list[Shot]:
    """Fotos reales de una cara a lo largo de la pala sintética, con la posición del dron que las explica.

    La cámara mira al norte con el gimbal horizontal: derecha = este, arriba = altitud. LE/TE van de la
    raíz a la punta; PS/SS, de la punta a la raíz (mismas vistas en orden inverso).
    """
    imgs, off = views(SCENE, angle, step, n)
    items = []
    for i, (img, (ox, oy)) in enumerate(zip(imgs, off)):
        east, up = ox * M_PER_PX, -oy * M_PER_PX
        lon = LON0 + math.degrees(east / (EARTH_RADIUS_M * math.cos(math.radians(LAT0))))
        if upscale != 1:
            img = cv2.resize(img, (VIEW_W * upscale, VIEW_H * upscale), interpolation=cv2.INTER_CUBIC)
        items.append((img, lon, ALT0 + up, root0 + step * i * M_PER_PX))
    if face in ("PS", "SS"):
        items.reverse()
    shots = []
    for order, (img, lon, alt, root_m) in enumerate(items):
        path = folder / blade / face / f"DJI_{blade}{face}_{order:04d}.JPG"
        write_jpg(path, img)
        shots.append(Shot(path=path, blade=blade, face=face, order=order, lat=LAT0, lon=lon, alt_m=alt,
                          yaw_deg=0.0, pitch_deg=0.0, distance_m=DIST, distance_kind=DIST_MEASURED,
                          root_m=root_m if with_root else None))
    return shots


def inspection(folder: Path, shots: list[Shot], source=SOURCE_NEXUS) -> SingleStopInspection:
    return SingleStopInspection(folder=folder, source=source, turbine="T01", blade_length_m=L, shots=shots)


def fake_exif(width=VIEW_W, f35=F35, model="FC6510", extra=None, unreadable=()):
    """Lector de EXIF falso con la firma de `read_exif_batch`."""
    calls = []

    def reader(paths, exiftool, cancel=None):
        calls.append(list(paths))
        meta = {"FocalLength": FOCAL, "Model": model, "ImageWidth": width, "ImageHeight": width * 3 // 4}
        if f35 is not None:
            meta["FocalLengthIn35mmFormat"] = f35
        meta.update(extra or {})
        return {Path(p): None if Path(p) in unreadable else dict(meta) for p in paths}

    reader.calls = calls
    return reader


def run(insp, out, progress=None, cancel=None, **kw):
    kw.setdefault("exif_reader", fake_exif())
    return reconstruct_single_stop(insp, L, None, EXIFTOOL, out, progress or (lambda *_: None),
                                   cancel or threading.Event(), **kw)


@pytest.fixture
def wtg(tmp_path):
    return tmp_path / "T 01"


def test_returns_one_section_per_face_with_strip_and_calibration(tmp_path, wtg):
    insp = inspection(wtg, make_face(wtg, "A", "LE") + make_face(wtg, "A", "PS", angle=20.0))
    res = run(insp, tmp_path / "out")
    assert [(s.blade, s.face) for s in res] == [("A", "LE"), ("A", "PS")]
    s = res[0]
    assert s.strip_path.is_file() and (s.blade, s.face) == ("A", "LE")
    assert s.strip_path == tmp_path / "out" / "T01_img_stitched" / "T01_A_LeadingEdge.jpg"
    img = load_image(s.strip_path)
    assert img.shape[:2] == (s.height_px, s.width_px)
    for s in res:
        cal = s.calibration
        assert set(cal) == {"tip_row_px", "root_row_px", "blade_length_m", "mm_per_px", "root_at_top"}
        assert isinstance(cal["tip_row_px"], int) and isinstance(cal["root_row_px"], int)
        assert 0 <= cal["tip_row_px"] < cal["root_row_px"] < s.height_px and cal["root_at_top"] is False
        assert cal["blade_length_m"] == L
        assert (cal["root_row_px"] - cal["tip_row_px"]) * cal["mm_per_px"] / 1000 == pytest.approx(82.0, rel=0.01)
        # 200 px de tira entre fotos: la escala viene de la geometría (1000·d/f_px)
        assert cal["mm_per_px"] == pytest.approx(200 * M_PER_PX * 1000 / 200, rel=0.02)
    assert [s.direction for s in res] == ["root_to_tip", "tip_to_root"]
    summary = json.loads((tmp_path / "out" / "T01_reconstruction.json").read_text(encoding="utf-8"))
    assert summary["method"] == "single_stop" and summary["version"] == 1 and summary["blade_length_m"] == L
    assert [(x["blade"], x["face"], x["strip"]) for x in summary["sections"]] == \
        [("A", "LE", "T01_A_LeadingEdge.jpg"), ("A", "PS", "T01_A_PressureSide.jpg")]
    assert summary["sections"][0]["calibration"] == res[0].calibration


def test_strip_scale_uses_the_reduced_photo_width(tmp_path, wtg):
    # fotos de 1600×1200: se reducen a 800×600 para unir; la focal en píxeles es la de 800
    insp = inspection(wtg, make_face(wtg, "A", "LE", upscale=4))
    s = run(insp, tmp_path / "out", exif_reader=fake_exif(width=1600))[0]
    cal = s.calibration
    f_px_small = 800 * FOCAL / SENSOR
    assert cal["mm_per_px"] == pytest.approx(1000 * DIST / f_px_small, rel=0.02)          # ≈ 18
    assert (cal["root_row_px"] - cal["tip_row_px"]) * cal["mm_per_px"] / 1000 == pytest.approx(82.0, rel=0.01)
    ys = [c["center_y_global"] for c in s.chord["image_centers"]]
    assert np.diff(ys) == pytest.approx([-400.0] * 5, abs=3)    # 200 px de la vista = 400 de la reducida
    assert not any("ajuste fino" in w for w in s.warnings)        # la geometría cuadra con la imagen
    # el GSD de cada foto es el de la foto original (1600 px)
    assert s.photos[0].gsd_mm_px == pytest.approx(DIST * 1000 * SENSOR / (FOCAL * 1600))


def test_strip_is_padded_when_photos_do_not_reach_root_or_tip(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE")
    shots = [replace(s, root_m=10.0 + 12.0 * i) for i, s in enumerate(shots)]   # 10 → 70 m
    s = run(inspection(wtg, shots), tmp_path / "out")[0]
    cal = s.calibration
    assert cal["mm_per_px"] == pytest.approx(60.0, rel=0.02)            # 12 m cada 200 px (1,6× la geometría)
    unpadded = 5 * 200 + VIEW_H
    assert s.height_px > unpadded + 40
    assert 0 <= cal["tip_row_px"] <= 2 and s.height_px - 3 <= cal["root_row_px"] < s.height_px
    img = load_image(s.strip_path)
    assert img[:cal["tip_row_px"] + 40].max() < 30 and img[-15:].max() < 30   # filas añadidas, negras
    top = s.chord["image_centers"][-1]["center_y_global"]
    assert top - cal["tip_row_px"] == pytest.approx(12_000 / 60, abs=3)        # la punta, 12 m por encima


def test_reduced_strip_keeps_calibration_and_chord_consistent(tmp_path, wtg, monkeypatch):
    # tira más alta que el límite: clamp_strip la reduce; calibración en la tira guardada,
    # cuerda en la tira sin reducir con scale_to_strip (como en Standard)
    monkeypatch.setattr("nexus_desktop.domain.reconstruction.MAX_STRIP_SIDE", 1000)
    s = run(inspection(wtg, make_face(wtg, "A", "LE")), tmp_path / "out")[0]
    factor = s.chord["scale_to_strip"]
    assert factor < 1 and s.height_px <= 1000
    cal = s.calibration
    assert cal["mm_per_px"] == pytest.approx(M_PER_PX * 1000 / factor, rel=0.02)
    assert (cal["root_row_px"] - cal["tip_row_px"]) * cal["mm_per_px"] / 1000 == pytest.approx(82.0, rel=0.01)
    assert s.chord["chord_end_root"]["y"] * factor == pytest.approx(cal["root_row_px"], abs=1)
    ys = [c["center_y_global"] * factor for c in s.chord["image_centers"]]
    assert np.diff(ys) == pytest.approx([-200.0 * factor] * 5, abs=2)


def test_radius_and_estimated_gsd_per_photo(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE")
    shots[0] = replace(shots[0], root_m=-1.5)
    shots[3] = replace(shots[3], distance_m=None)
    s = run(inspection(wtg, shots), tmp_path / "out")[0]
    assert [p.path for p in s.photos] == [x.path for x in shots]
    assert s.photos[0].radius_m == 0.0
    assert [p.radius_m for p in s.photos[1:]] == pytest.approx([x.root_m for x in shots[1:]])
    for i, p in enumerate(s.photos):
        if i == 3:
            assert p.gsd_mm_px is None and p.gsd_source is None and not p.gsd_estimated
            continue
        assert p.gsd_estimated is True and p.gsd_source == "mosaic_calibration" and p.gsd_confidence == "low"
        assert p.gsd_mm_px == pytest.approx(DIST * 1000 * SENSOR / (FOCAL * VIEW_W))


def test_radius_is_capped_at_blade_length(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE", root0=L + 2.0 - 5 * 200 * M_PER_PX)   # la última foto, 2 m más allá
    assert shots[-1].root_m == pytest.approx(L + 2.0)
    s = run(inspection(wtg, shots), tmp_path / "out")[0]
    assert s.photos[-1].radius_m == L


def test_exif_laser_gsd_wins_over_flight_data(tmp_path, wtg):
    insp = inspection(wtg, make_face(wtg, "A", "LE"))
    reader = fake_exif(extra={"LRFTargetDistance": 9.0, "CalibratedFocalLength": 3000.0})
    s = run(insp, tmp_path / "out", exif_reader=reader)[0]
    for p in s.photos:
        assert p.gsd_source == "lrf" and p.gsd_confidence == "high" and p.gsd_estimated is False
        assert p.gsd_mm_px == pytest.approx(3.0)


def test_chord_has_what_verification_reads(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE")
    s = run(inspection(wtg, shots), tmp_path / "out")[0]
    assert set(s.chord) >= {"photos", "image_centers", "scale_to_strip"}
    assert s.chord["image_centers"][0].keys() >= {"center_y_global"}
    assert s.chord["photos"] == [x.path.name for x in shots]
    centers = s.chord["image_centers"]
    assert [c["index"] for c in centers] == list(range(len(shots)))
    ys = [c["center_y_global"] * s.chord["scale_to_strip"] for c in centers]
    assert ys == sorted(ys, reverse=True)                       # la raíz abajo, la punta arriba
    assert all(0 <= y < s.height_px for y in ys)
    assert np.diff(ys) == pytest.approx([-200.0] * 5, abs=2)
    assert all(0 <= c["center_x_global"] < s.width_px for c in centers)
    assert s.chord["scale_to_strip"] == 1.0
    assert s.chord["chord_start_tip"]["y"] == pytest.approx(s.calibration["tip_row_px"], abs=1)
    assert s.chord["chord_end_root"]["y"] == pytest.approx(s.calibration["root_row_px"], abs=1)
    assert set(s.chord["chord_start_tip"]) == {"x", "y"} == set(s.chord["chord_end_root"])


@pytest.mark.parametrize("broken", ["no_position", "same_position", "all_gps_zero", "inconsistent"])
def test_face_without_positions_is_skipped_with_warning(tmp_path, wtg, broken):
    good = make_face(wtg, "A", "LE")
    bad = make_face(wtg, "A", "TE")
    if broken == "no_position":
        bad = [replace(s, lat=None, lon=None, alt_m=None) for s in bad]
    elif broken == "same_position":
        bad = [replace(s, lat=LAT0, lon=LON0, alt_m=ALT0) for s in bad]
    elif broken == "all_gps_zero":
        bad = [replace(s, lat=0.0, lon=0.0, alt_m=0.0) for s in bad]
    else:   # una foto a 4 km de las demás, de lado: la tira saldría de más de 100 000 px de ancho
        bad[3] = replace(bad[3], lon=bad[3].lon + 0.05)
    messages = []
    res = run(inspection(wtg, good + bad + make_face(wtg, "B", "LE")), tmp_path / "out",
              progress=lambda m, f: messages.append(m))
    assert [(s.blade, s.face) for s in res] == [("A", "LE"), ("B", "LE")]
    if broken == "inconsistent":
        assert any(m.startswith("No se pudo unir A/TE:") and "posiciones" in m for m in messages)
    else:
        assert NO_POSITION.format("A", "TE") in messages
    assert not (tmp_path / "out" / "T01_img_stitched" / "T01_A_TrailingEdge.jpg").exists()


def test_one_photo_with_gps_at_zero_is_interpolated(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE")
    shots[2] = replace(shots[2], lat=0.0, lon=0.0, alt_m=0.0)
    res = run(inspection(wtg, shots), tmp_path / "out")
    assert [(s.blade, s.face) for s in res] == [("A", "LE")]
    ys = [c["center_y_global"] for c in res[0].chord["image_centers"]]
    assert np.diff(ys) == pytest.approx([-200.0] * 5, abs=2)


def test_memory_error_in_one_face_does_not_stop_the_run(tmp_path, wtg, monkeypatch):
    real = rc.stitch_face

    def stitch(images, offsets, angle, masks=None, fine=True, **kw):
        if abs(angle - 30.0) < 1.0:
            raise MemoryError
        return real(images, offsets, angle, masks, fine=fine, **kw)

    monkeypatch.setattr(rc, "stitch_face", stitch)
    messages = []
    insp = inspection(wtg, make_face(wtg, "A", "LE") + make_face(wtg, "A", "TE", angle=30.0)
                      + make_face(wtg, "B", "LE"))
    res = run(insp, tmp_path / "out", progress=lambda m, f: messages.append(m))
    assert [(s.blade, s.face) for s in res] == [("A", "LE"), ("B", "LE")]
    assert any(m.startswith("No se pudo unir A/TE:") for m in messages)


def test_flat_root_distances_give_an_unreliable_scale(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE")
    shots = [replace(s, root_m=10.0 + 0.5 * i) for i, s in enumerate(shots)]   # 2,5 m en toda la cara
    messages = []
    res = run(inspection(wtg, shots + make_face(wtg, "A", "TE")), tmp_path / "out",
              progress=lambda m, f: messages.append(m))
    assert [(s.blade, s.face) for s in res] == [("A", "TE")]
    assert any(m.startswith("No se pudo unir A/LE:") and "escala" in m for m in messages)


def test_padded_strip_taller_than_the_limit_is_skipped(tmp_path, wtg, monkeypatch):
    monkeypatch.setattr(rc, "MAX_STRIP_SIDE", 1500)   # la cara completa (82 m) necesita ~2200 filas
    messages = []
    res = run(inspection(wtg, make_face(wtg, "A", "LE")), tmp_path / "out",
              progress=lambda m, f: messages.append(m))
    assert res == []
    assert any(m.startswith("No se pudo unir A/LE:") for m in messages)


def test_unreadable_exif_is_one_warning_per_face(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE")
    reader = fake_exif(unreadable={shots[1].path, shots[4].path})
    s = run(inspection(wtg, shots), tmp_path / "out", exif_reader=reader)[0]
    exif_warnings = [w for w in s.warnings if "exiftool" in w]
    assert len(exif_warnings) == 1 and "2 de 6" in exif_warnings[0]
    assert s.photos[1].gsd_estimated is True     # sin EXIF: GSD con la distancia del vuelo


def test_sensor_width_from_35mm_focal_uses_the_diagonal():
    assert sensor_width_mm(35.0, 35.0, 8192, 5460) == pytest.approx(36.0, abs=0.05)   # P1, 3:2
    assert sensor_width_mm(8.8, 24.0, 4000, 3000) == pytest.approx(12.69, abs=0.01)    # 4:3


def test_excel_origin_estimates_root_distance_and_warns(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE", with_root=False)
    messages = []
    s = run(inspection(wtg, shots, source=SOURCE_EXCEL), tmp_path / "out",
            progress=lambda m, f: messages.append(m))[0]
    assert EXCEL_WARNING in s.warnings and EXCEL_WARNING in messages
    expected = root_distances_from_path(shots, L, root_to_tip=True)
    assert [p.radius_m for p in s.photos] == pytest.approx([min(max(r, 0.0), L) for r in expected])
    assert expected[0] < expected[-1]
    cal = s.calibration
    assert (cal["root_row_px"] - cal["tip_row_px"]) * cal["mm_per_px"] / 1000 == pytest.approx(82.0, rel=0.01)


def test_doubtful_and_planned_distance_become_section_warnings(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE")
    shots[2] = replace(shots[2], doubtful="a 4,2 m de su posición planificada")
    shots[4] = replace(shots[4], distance_kind=DIST_PLANNED)
    messages = []
    s = run(inspection(wtg, shots), tmp_path / "out", progress=lambda m, f: messages.append(m))[0]
    doubtful = [w for w in s.warnings if shots[2].path.name in w]
    assert len(doubtful) == 1 and "a 4,2 m de su posición planificada" in doubtful[0]
    planned = [w for w in s.warnings if "plan" in w and "1 foto" in w]
    assert len(planned) == 1
    assert doubtful[0] in messages and planned[0] in messages


def test_unreadable_photo_is_left_out_with_warning(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE")
    shots[2].path.write_bytes(b"no es un jpg")
    s = run(inspection(wtg, shots), tmp_path / "out")[0]
    assert shots[2].path.name not in s.chord["photos"] and len(s.chord["photos"]) == 5
    assert any(shots[2].path.name in w for w in s.warnings)
    assert len(s.photos) == 6


def test_face_with_less_than_two_readable_photos_is_skipped(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE", n=2)
    shots[0].path.write_bytes(b"")
    messages = []
    res = run(inspection(wtg, shots + make_face(wtg, "A", "TE")), tmp_path / "out",
              progress=lambda m, f: messages.append(m))
    assert [(s.blade, s.face) for s in res] == [("A", "TE")]
    assert any("A/LE" in m and "2 fotos" in m for m in messages)


def test_p1_without_35mm_focal_uses_its_sensor(tmp_path, wtg):
    insp = inspection(wtg, make_face(wtg, "A", "LE"))
    s = run(insp, tmp_path / "out", fine=False, exif_reader=fake_exif(f35=None, model="ZenmuseP1"))[0]
    assert s.calibration["mm_per_px"] == pytest.approx(1000 * DIST * 35.9 / (VIEW_W * FOCAL), rel=0.01)


def test_unknown_sensor_skips_the_face(tmp_path, wtg):
    insp = inspection(wtg, make_face(wtg, "A", "LE"))
    messages = []
    res = run(insp, tmp_path / "out", progress=lambda m, f: messages.append(m),
              exif_reader=fake_exif(f35=None, model="FC3411"))
    assert res == []
    assert any("A/LE" in m and "sensor" in m for m in messages)


class BrightSegmenter:
    """Segmentador falso: la pala sintética es lo claro (las marcas oscuras se rellenan)."""

    def __init__(self):
        self.seen = []

    def predict(self, img):
        self.seen.append(img)
        mask = np.where(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) > 200, 255, 0).astype(np.uint8)
        return cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((15, 1), np.uint8))


def test_segmenter_sees_the_blade_vertical_and_the_full_frame_is_kept(tmp_path, wtg):
    seg = BrightSegmenter()
    insp = inspection(wtg, make_face(wtg, "A", "LE", angle=30.0))
    messages = []
    s = reconstruct_single_stop(insp, L, seg, EXIFTOOL, tmp_path / "out", lambda m, f: messages.append(m),
                                threading.Event(), exif_reader=fake_exif())[0]
    assert len(seg.seen) == 6
    for img in list(seg.seen):                # el modelo recibe la foto girada: la pala vertical
        rows = [np.flatnonzero(r) for r in seg.predict(img) > 0]
        mid = len(rows) // 2                  # filas centrales: ahí la pala no toca el borde de la foto
        centres = [r.mean() for r in rows[mid - 50:mid + 50] if r.size]
        assert len(centres) == 100 and np.ptp(centres) <= 2
    turned = rotate_image(np.zeros((VIEW_H, VIEW_W, 3), np.uint8), 30.0)[0]
    assert s.width_px >= turned.shape[1] - 3   # sin recorte a la pala: la foto entera (girada)
    assert not any("ajuste fino" in m for m in messages)
    ys = [c["center_y_global"] for c in s.chord["image_centers"]]
    assert np.diff(ys) == pytest.approx([-200.0] * 5, abs=2)


def test_only_one_face_and_excluded_photos(tmp_path, wtg):
    le = make_face(wtg, "A", "LE")
    insp = inspection(wtg, le + make_face(wtg, "A", "TE"))
    res = run(insp, tmp_path / "out", only=("A", "LE"), excluded=frozenset({le[2].path}))
    assert [(s.blade, s.face) for s in res] == [("A", "LE")]
    s = res[0]
    assert le[2].path.name not in s.chord["photos"] and len(s.chord["photos"]) == 5
    assert [p.path for p in s.photos] == [x.path for x in le]
    assert s.photos[2].radius_m == pytest.approx(le[2].root_m)
    assert not (tmp_path / "out" / "T01_reconstruction.json").exists()


def test_cancel_returns_what_is_done(tmp_path, wtg):
    insp = inspection(wtg, make_face(wtg, "A", "LE") + make_face(wtg, "A", "TE"))
    cancel = threading.Event()

    def progress(message, fraction):
        if message.startswith("Tira guardada"):
            cancel.set()

    res = run(insp, tmp_path / "out", progress=progress, cancel=cancel)
    assert [(s.blade, s.face) for s in res] == [("A", "LE")]


def test_cancel_before_start_returns_nothing(tmp_path, wtg):
    cancel = threading.Event()
    cancel.set()
    assert run(inspection(wtg, make_face(wtg, "A", "LE")), tmp_path / "out", cancel=cancel) == []


def test_original_photos_are_untouched(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE") + make_face(wtg, "A", "SS", angle=-15.0)
    before = {s.path: hashlib.sha256(s.path.read_bytes()).hexdigest() for s in shots}
    run(inspection(wtg, shots), tmp_path / "out")
    assert {p: hashlib.sha256(p.read_bytes()).hexdigest() for p in before} == before


def exif_with_gps(shots, base=None, skip=()):
    """Lector de EXIF falso con el GPS de cada foto (la posición verdadera de `make_face`)."""
    gps = {s.path: {"GPSLatitude": s.lat, "GPSLongitude": s.lon, "GPSAltitude": s.alt_m}
           for s in shots if s.path not in skip}
    base = base or fake_exif()

    def reader(paths, exiftool, cancel=None):
        out = base(paths, exiftool, cancel)
        for p, meta in out.items():
            if meta is not None:
                meta.update(gps.get(Path(p), {}))
        return out

    return reader


def shifted(shots, dlat=-5.5, dlon=7.7, dalt=-26.3):
    """Las mismas fotos con las coordenadas desplazadas en grados (como un Excel anonimizado)."""
    return [replace(s, lat=s.lat + dlat, lon=s.lon + dlon, alt_m=s.alt_m + dalt) for s in shots]


def test_positions_come_from_the_photo_gps_and_differences_are_warned_once(tmp_path, wtg):
    true_le = make_face(wtg, "A", "LE", angle=60.0, with_root=False)
    true_ps = make_face(wtg, "A", "PS", angle=60.0, with_root=False)
    reader = exif_with_gps(true_le + true_ps)
    # sin ajuste fino: en la escena sintética corregiría parte del error y ocultaría la geometría
    ref = run(inspection(wtg, true_le + true_ps, SOURCE_EXCEL), tmp_path / "ref", exif_reader=reader, fine=False)

    excel = shifted(true_le) + shifted(true_ps)
    insp = inspection(wtg, excel, SOURCE_EXCEL)
    messages = []
    res = run(insp, tmp_path / "out", exif_reader=reader, progress=lambda m, f: messages.append(m), fine=False)
    for a, b in zip(ref, res):
        assert [c["center_y_global"] for c in b.chord["image_centers"]] == \
            pytest.approx([c["center_y_global"] for c in a.chord["image_centers"]], abs=0.5)
        assert b.calibration == a.calibration
        assert [p.radius_m for p in b.photos] == pytest.approx([p.radius_m for p in a.photos])
    gps = [m for m in messages if "coordenadas" in m]
    assert gps == ["Atención: las coordenadas del Excel no coinciden con las del GPS de las fotos (12 de 12 "
                   "fotos a más de 20 m, hasta 897 km); se usan las de las fotos."]
    assert all(s.warnings.count(gps[0]) == 1 for s in res)   # también queda en cada cara afectada
    assert insp.shots == excel                      # las fotos de la inspección no se tocan


def test_the_gps_warning_is_kept_only_in_the_faces_it_affects(tmp_path, wtg):
    true_le = make_face(wtg, "A", "LE", angle=60.0, with_root=False)
    true_ps = make_face(wtg, "A", "PS", angle=60.0, with_root=False)
    reader = exif_with_gps(true_le + true_ps)
    messages = []
    res = run(inspection(wtg, shifted(true_le) + true_ps, SOURCE_EXCEL), tmp_path / "out", exif_reader=reader,
              progress=lambda m, f: messages.append(m), fine=False)
    gps = [m for m in messages if "coordenadas" in m]
    assert gps == ["Atención: las coordenadas del Excel no coinciden con las del GPS de las fotos (6 de 12 "
                   "fotos a más de 20 m, hasta 897 km); se usan las de las fotos."]
    by_face = {(r.blade, r.face): r.warnings for r in res}
    assert by_face[("A", "LE")].count(gps[0]) == 1
    assert not any("coordenadas" in w for w in by_face[("A", "PS")])


def test_without_the_shift_the_excel_positions_would_change_the_strip(tmp_path, wtg):
    # control de la prueba anterior: el desplazamiento en grados sí deforma la geometría
    true_le = make_face(wtg, "A", "LE", angle=60.0, with_root=False)
    ref = run(inspection(wtg, true_le, SOURCE_EXCEL), tmp_path / "ref", fine=False)[0]
    bad = run(inspection(wtg, shifted(true_le), SOURCE_EXCEL), tmp_path / "bad", fine=False)[0]
    ys_ref = [c["center_y_global"] for c in ref.chord["image_centers"]]
    ys_bad = [c["center_y_global"] for c in bad.chord["image_centers"]]
    assert abs((ys_bad[0] - ys_bad[-1]) - (ys_ref[0] - ys_ref[-1])) > 20


def test_small_gps_differences_are_not_warned(tmp_path, wtg):
    true_le = make_face(wtg, "A", "LE")
    messages = []
    run(inspection(wtg, shifted(true_le, dlat=0.0001, dlon=0.0, dalt=0.0)), tmp_path / "out",
        exif_reader=exif_with_gps(true_le), progress=lambda m, f: messages.append(m))
    assert not any("coordenadas" in m for m in messages)          # 11 m: dentro de la tolerancia


def test_app_positions_are_named_in_the_warning(tmp_path, wtg):
    true_le = make_face(wtg, "A", "LE")
    messages = []
    run(inspection(wtg, shifted(true_le, dlat=0.001, dlon=0.0, dalt=0.0)), tmp_path / "out",
        exif_reader=exif_with_gps(true_le), progress=lambda m, f: messages.append(m))
    gps = [m for m in messages if "coordenadas" in m]
    assert len(gps) == 1 and "de Nexus App" in gps[0] and "hasta 111 m" in gps[0]


def test_photos_without_gps_in_most_of_the_face_keep_the_excel_positions(tmp_path, wtg):
    true_le = make_face(wtg, "A", "LE", angle=60.0, with_root=False)
    reader = exif_with_gps(true_le, skip={s.path for s in true_le[:4]})     # 2 de 6 con GPS
    excel = run(inspection(wtg, shifted(true_le), SOURCE_EXCEL), tmp_path / "excel", fine=False)[0]
    mixed = run(inspection(wtg, shifted(true_le), SOURCE_EXCEL), tmp_path / "mixed", exif_reader=reader,
                fine=False)[0]
    assert [c["center_y_global"] for c in mixed.chord["image_centers"]] == \
        pytest.approx([c["center_y_global"] for c in excel.chord["image_centers"]])


def test_one_photo_without_gps_is_interpolated_between_its_neighbours(tmp_path, wtg):
    true_le = make_face(wtg, "A", "LE")
    reader = exif_with_gps(true_le, skip={true_le[2].path})
    s = run(inspection(wtg, shifted(true_le)), tmp_path / "out", exif_reader=reader)[0]
    ys = [c["center_y_global"] for c in s.chord["image_centers"]]
    assert np.diff(ys) == pytest.approx([-200.0] * 5, abs=2)


# --- eje de la pala por foto y anclaje en la raíz y la punta (Task 10) ----------------------

PERPENDICULAR = "fotos con la cámara a más de 15° de la perpendicular a la pala: medidas poco fiables en ellas"


def test_each_photo_carries_its_blade_axis_and_place_in_the_strip(tmp_path, wtg):
    le = make_face(wtg, "A", "LE", upscale=4)
    s = run(inspection(wtg, le), tmp_path / "out", exif_reader=fake_exif(width=1600),
            excluded=frozenset({le[4].path}))[0]
    factor = s.chord["scale_to_strip"]
    rows = {name: c["center_y_global"] * factor for name, c in zip(s.chord["photos"], s.chord["image_centers"])}
    for i, p in enumerate(s.photos):
        assert p.axis_image_deg == pytest.approx(0.0, abs=0.5)     # la pala vertical, punta arriba
        assert p.axis_view_deg == pytest.approx(90.0, abs=0.5)
        assert p.focal_px == pytest.approx(1600 * FOCAL / SENSOR)   # ancho ORIGINAL, no el reducido (800)
        assert p.s_m == pytest.approx(le[i].root_m - le[0].root_m, abs=0.05)
        assert p.axis_confidence == "high"
        if i == 4:
            assert p.center_row_px is None                          # excluida de la tira
        else:
            assert p.center_row_px == pytest.approx(rows[le[i].path.name])
    cal = s.calibration
    assert s.radius_confidence == "low"
    assert s.anchors == {"root_row_px": cal["root_row_px"], "tip_row_px": cal["tip_row_px"],
                         "root_confirmed": False, "tip_confirmed": False}
    assert [p.radius_m for p in s.photos] == pytest.approx([x.root_m for x in le])   # los de hoy
    assert not any("perpendicular" in w for w in s.warnings)


def test_reconstruction_summary_has_the_new_fields(tmp_path, wtg):
    s = run(inspection(wtg, make_face(wtg, "A", "LE")), tmp_path / "out")[0]
    summary = json.loads((tmp_path / "out" / "T01_reconstruction.json").read_text(encoding="utf-8"))
    sec = summary["sections"][0]
    assert sec["radius_confidence"] == "low" and sec["anchors"] == s.anchors
    first = sec["photos"][0]
    assert first["axis_image_deg"] == pytest.approx(s.photos[0].axis_image_deg)
    assert first["focal_px"] == pytest.approx(s.photos[0].focal_px)
    assert first["center_row_px"] == pytest.approx(s.photos[0].center_row_px)
    assert first["axis_confidence"] == "high" and "s_m" in first and "axis_view_deg" in first


def test_low_resolution_is_warned(tmp_path, wtg):
    s = run(inspection(wtg, make_face(wtg, "A", "LE")), tmp_path / "out")[0]
    assert s.photos[0].gsd_mm_px > 1                                # 37,5 mm/px en la escena sintética
    assert "Resolución menor de 1 px/mm en 6 fotos" in s.warnings
    laser = run(inspection(wtg, make_face(wtg, "A", "LE")), tmp_path / "laser",
                exif_reader=fake_exif(extra={"LRFTargetDistance": 2.0, "CalibratedFocalLength": 3000.0}))[0]
    assert laser.photos[0].gsd_mm_px < 1
    assert not any(w.startswith("Resolución menor") for w in laser.warnings)


def test_photo_seen_far_from_perpendicular_has_low_axis_confidence(tmp_path, wtg, monkeypatch):
    real = rc.photo_axes

    def tilted(shots, root_to_tip):
        axes = real(shots, root_to_tip)
        axes[1] = replace(axes[1], axis_view_deg=60.0)
        axes[3] = replace(axes[3], axis_image_deg=None, axis_view_deg=None)   # mira a lo largo de la pala
        return axes

    monkeypatch.setattr(rc, "photo_axes", tilted)
    s = run(inspection(wtg, make_face(wtg, "A", "LE")), tmp_path / "out")[0]
    assert s.photos[1].axis_confidence == "low" and s.photos[1].axis_view_deg == 60.0
    assert s.photos[3].axis_confidence == "low"
    assert (s.photos[3].axis_image_deg, s.photos[3].axis_view_deg, s.photos[3].focal_px) == (None, None, None)
    assert s.photos[3].s_m is not None
    assert [p.axis_confidence for i, p in enumerate(s.photos) if i not in (1, 3)] == ["high"] * 4
    assert f"2 {PERPENDICULAR}" in s.warnings


@pytest.mark.parametrize("residual, low", [((2.9, 3.9), False), ((3.1, 0.0), True), ((0.0, -4.1), True),
                                           ((-3.1, 0.0), True)])
def test_large_residuals_give_low_axis_confidence(tmp_path, wtg, monkeypatch, residual, low):
    real = rc.photo_axes

    def off(shots, root_to_tip):
        axes = real(shots, root_to_tip)
        axes[2] = replace(axes[2], depth_residual_m=residual[0], side_residual_m=residual[1])
        return axes

    monkeypatch.setattr(rc, "photo_axes", off)
    s = run(inspection(wtg, make_face(wtg, "A", "LE")), tmp_path / "out")[0]
    assert s.photos[2].axis_confidence == ("low" if low else "high")
    assert not any("perpendicular" in w for w in s.warnings)        # el ángulo sigue cerca de 90°


def test_face_without_axis_geometry_keeps_the_strip_without_axis_fields(tmp_path, wtg, monkeypatch):
    def none(shots, root_to_tip):
        raise rc.NoGeometry("sin eje")

    monkeypatch.setattr(rc, "photo_axes", none)
    s = run(inspection(wtg, make_face(wtg, "A", "LE")), tmp_path / "out")[0]
    # sin eje, la medida es poco fiable (revisión final, I1): axis_confidence «low», no None
    assert all(p.axis_image_deg is None and p.s_m is None and p.axis_confidence == "low" for p in s.photos)
    assert all(p.center_row_px is not None for p in s.photos)
    assert s.radius_confidence == "low"


def _processed(tmp_path, wtg, face="LE"):
    shots = make_face(wtg, "A", face)
    return shots, run(inspection(wtg, shots), tmp_path / "out")[0]


def test_reanchor_with_root_and_tip_is_high_confidence(tmp_path, wtg):
    shots, s = _processed(tmp_path, wtg)
    cal = s.calibration
    before = [p.radius_m for p in s.photos]
    out = reanchor(s, L, float(cal["root_row_px"]), float(cal["tip_row_px"]))
    assert out.radius_confidence == "high"
    assert out.anchors == {"root_row_px": cal["root_row_px"], "tip_row_px": cal["tip_row_px"],
                           "root_confirmed": True, "tip_confirmed": True}
    radii = [p.radius_m for p in out.photos]
    assert radii == sorted(radii) and len(set(radii)) == len(radii)          # monótonos
    assert radii == pytest.approx([x.root_m for x in shots], abs=0.5)        # la calibración ya cuadraba
    assert out.calibration["mm_per_px"] == pytest.approx(L * 1000 / (cal["root_row_px"] - cal["tip_row_px"]))
    assert out.calibration["root_at_top"] is False
    assert [p.radius_m for p in s.photos] == before and s.radius_confidence == "low"   # la original no cambia
    assert not any(w.startswith("Longitud medida") for w in out.warnings)


def test_reanchor_moves_the_radii_with_the_confirmed_rows(tmp_path, wtg):
    shots, s = _processed(tmp_path, wtg)
    cal = s.calibration
    px_per_m = 1000 / cal["mm_per_px"]
    # la raíz confirmada 2 m más arriba (hacia la punta) que la de la calibración, la punta igual
    out = reanchor(s, L, cal["root_row_px"] - 2 * px_per_m, float(cal["tip_row_px"]))
    assert out.calibration["root_row_px"] == round(cal["root_row_px"] - 2 * px_per_m)
    gap = cal["root_row_px"] - 2 * px_per_m - cal["tip_row_px"]
    assert out.calibration["mm_per_px"] == pytest.approx(L * 1000 / gap, rel=1e-9)
    assert gap * cal["mm_per_px"] / 1000 == pytest.approx(L - 2, abs=0.1)
    expected = [L * (x.root_m - 2) / (L - 2) for x in shots]
    assert [p.radius_m for p in out.photos] == pytest.approx(expected, abs=0.5)
    warning = [w for w in out.warnings if w.startswith("Longitud medida con el vuelo")]
    assert len(warning) == 1
    assert re.fullmatch(r"Longitud medida con el vuelo: (79,\d|80,\d) m frente a 82,0 m \(-2,\d %\)", warning[0])
    again = reanchor(out, L, float(cal["root_row_px"]), float(cal["tip_row_px"]))
    assert not any(w.startswith("Longitud medida") for w in again.warnings)   # el aviso anterior se quita


@pytest.mark.parametrize("which", ["root", "tip"])
def test_reanchor_with_one_row_is_medium_confidence(tmp_path, wtg, which):
    shots, s = _processed(tmp_path, wtg)
    cal = s.calibration
    root = float(cal["root_row_px"]) if which == "root" else None
    tip = float(cal["tip_row_px"]) if which == "tip" else None
    out = reanchor(s, L, root, tip)
    assert out.radius_confidence == "medium"
    assert out.anchors["root_confirmed"] is (which == "root") and out.anchors["tip_confirmed"] is (which == "tip")
    assert [p.radius_m for p in out.photos] == pytest.approx([x.root_m for x in shots], abs=0.5)
    assert out.calibration["mm_per_px"] == pytest.approx(cal["mm_per_px"], rel=0.02)
    assert abs(out.calibration["root_row_px"] - cal["root_row_px"]) <= 10
    assert abs(out.calibration["tip_row_px"] - cal["tip_row_px"]) <= 10


def test_reanchor_with_inverted_rows_fails_and_keeps_the_section(tmp_path, wtg):
    _shots, s = _processed(tmp_path, wtg)
    cal = s.calibration
    before = (dict(s.calibration), dict(s.anchors), s.radius_confidence, [p.radius_m for p in s.photos],
              list(s.warnings))
    with pytest.raises(AnchorError):
        reanchor(s, L, float(cal["tip_row_px"]), float(cal["root_row_px"]))
    assert (s.calibration, s.anchors, s.radius_confidence, [p.radius_m for p in s.photos], s.warnings) == before


def test_reanchor_outside_the_strip_fails(tmp_path, wtg):
    _shots, s = _processed(tmp_path, wtg)
    with pytest.raises(AnchorError):
        reanchor(s, L, float(s.height_px + 50), float(s.calibration["tip_row_px"]))
    with pytest.raises(AnchorError):
        reanchor(s, L, float(s.calibration["root_row_px"]), -1.0)


def test_reanchor_without_rows_keeps_the_estimated_radii(tmp_path, wtg):
    _shots, s = _processed(tmp_path, wtg)
    out = reanchor(s, L, None, None)
    assert out.radius_confidence == "low"
    assert [p.radius_m for p in out.photos] == [p.radius_m for p in s.photos]
    assert out.anchors["root_confirmed"] is False and out.anchors["tip_confirmed"] is False
    assert out.calibration == s.calibration


def test_reanchor_on_a_tip_to_root_face(tmp_path, wtg):
    shots, s = _processed(tmp_path, wtg, face="PS")
    cal = s.calibration
    out = reanchor(s, L, float(cal["root_row_px"]), float(cal["tip_row_px"]))
    assert out.radius_confidence == "high"
    assert [p.radius_m for p in out.photos] == pytest.approx([x.root_m for x in shots], abs=0.5)


# --- ronda de arreglos 1 (Task 10) ------------------------------------------------------------

def _found_row(strip: np.ndarray, photo: np.ndarray, factor: float) -> float:
    """Fila del centro de `photo` en la tira guardada, buscando su parte central en la imagen."""
    half_h, half_w = 120, 160
    cy, cx = VIEW_H // 2, VIEW_W // 2
    patch = photo[cy - half_h:cy + half_h, cx - half_w:cx + half_w]
    if factor != 1.0:
        patch = cv2.resize(patch, None, fx=factor, fy=factor, interpolation=cv2.INTER_AREA)
    result = cv2.matchTemplate(cv2.cvtColor(strip, cv2.COLOR_BGR2GRAY), cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY),
                               cv2.TM_CCOEFF_NORMED)
    _min, best, _minloc, (_x, y) = cv2.minMaxLoc(result)
    assert best > 0.9
    # el centro del recorte es la fila VIEW_H // 2 de la foto; su centro, (VIEW_H − 1) / 2
    return y + patch.shape[0] / 2 - (VIEW_H // 2 - (VIEW_H - 1) / 2) * factor


@pytest.mark.parametrize("max_side", [None, 1000])
def test_center_row_is_where_the_photo_is_in_the_saved_strip(tmp_path, wtg, monkeypatch, max_side):
    if max_side:   # tira reducida por clamp_strip
        monkeypatch.setattr("nexus_desktop.domain.reconstruction.MAX_STRIP_SIDE", max_side)
    shots = make_face(wtg, "A", "LE")
    s = run(inspection(wtg, shots), tmp_path / "out", fine=False)[0]
    factor = s.chord["scale_to_strip"]
    assert (factor < 1) == bool(max_side)
    strip = load_image(s.strip_path)
    for shot, photo in zip(shots, s.photos):
        found = _found_row(strip, load_image(shot.path), factor)
        assert photo.center_row_px == pytest.approx(found, abs=1.5)


def _synthetic_section(height=1000, rows_per_m=10.0, first_row=100.0, n=6) -> SectionResult:
    """Sección hecha a mano: la foto k mira s = 10·k m y su centro está en first_row + rows_per_m·s."""
    photos = [PhotoResult(path=Path(f"f{k}.jpg"), radius_m=10.0 * k, gsd_mm_px=1.0, s_m=10.0 * k,
                          center_row_px=first_row + rows_per_m * 10.0 * k) for k in range(n)]
    return SectionResult(blade="A", face="LE", strip_path=Path("tira.jpg"), width_px=400, height_px=height,
                         calibration={"root_row_px": 0, "tip_row_px": 0, "blade_length_m": L, "mm_per_px": 1.0,
                                      "root_at_top": False},
                         photos=photos, radius_confidence="low",
                         anchors={"root_row_px": 0.0, "tip_row_px": 0.0, "root_confirmed": False,
                                  "tip_confirmed": False})


def _snapshot(s):
    return (dict(s.calibration), dict(s.anchors), s.radius_confidence, [p.radius_m for p in s.photos],
            list(s.warnings))


@pytest.mark.parametrize("which", ["root", "tip"])
def test_one_anchor_on_the_wrong_end_is_refused(tmp_path, wtg, which):
    _shots, s = _processed(tmp_path, wtg)
    cal = s.calibration
    before = _snapshot(s)
    with pytest.raises(AnchorError, match="muy fuera de la tira"):
        if which == "root":    # la raíz confirmada donde está la punta
            reanchor(s, L, float(cal["tip_row_px"]), None)
        else:                  # la punta confirmada donde está la raíz
            reanchor(s, L, None, float(cal["root_row_px"]))
    assert _snapshot(s) == before


def test_derived_end_slightly_outside_the_strip_is_kept_unclamped(tmp_path, wtg):
    shots, s = _processed(tmp_path, wtg)
    cal = s.calibration
    px_per_m = 1000 / cal["mm_per_px"]
    assert cal["tip_row_px"] <= 2                                    # la punta, arriba del todo
    root = cal["root_row_px"] - 2 * px_per_m                         # 2 m (2,4 % de L) hacia la punta
    out = reanchor(s, L, root, None)
    tip = out.calibration["tip_row_px"]
    assert isinstance(tip, int) and tip < 0                          # fuera de la tira, sin recortar
    assert out.anchors["tip_row_px"] == tip
    assert out.calibration["root_row_px"] == round(root)
    span = abs(tip - out.calibration["root_row_px"])
    assert span * out.calibration["mm_per_px"] == pytest.approx(L * 1000, rel=0.005)
    assert out.radius_confidence == "medium"
    assert [p.radius_m for p in out.photos] == pytest.approx([max(x.root_m - 2, 0.0) for x in shots], abs=0.5)
    # más allá del 5 % (5 m): no se acepta
    with pytest.raises(AnchorError):
        reanchor(s, L, cal["root_row_px"] - 5 * px_per_m, None)


@pytest.mark.parametrize("which", ["root", "tip"])
def test_one_anchor_with_the_root_at_the_top(which):
    s = _synthetic_section()                       # 10 filas por metro, la raíz (s = 0) en la fila 100
    if which == "root":
        out = reanchor(s, L, 100.0, None)
    else:
        out = reanchor(s, L, None, 100.0 + 10.0 * L)
    cal = out.calibration
    assert (cal["root_row_px"], cal["tip_row_px"]) == (100, 920)
    assert cal["root_at_top"] is True and cal["mm_per_px"] == pytest.approx(100.0)
    assert out.anchors["root_row_px"] == 100.0 and out.anchors["tip_row_px"] == 920.0
    assert out.radius_confidence == "medium"
    assert [p.radius_m for p in out.photos] == pytest.approx([10.0 * k for k in range(6)])


def test_axis_values_are_all_set_or_all_none(tmp_path):
    shots = [Shot(path=tmp_path / f"{k}.jpg", blade="A", face="LE", order=k, lat=None, lon=None, alt_m=None,
                  yaw_deg=0.0, pitch_deg=0.0, distance_m=None, distance_kind=None, root_m=5.0 * k)
             for k in range(2)]
    axes = [PhotoAxis(axis_image_deg=1.0, axis_view_deg=90.0, s_m=5.0 * k, depth_residual_m=0.0,
                      side_residual_m=0.0) for k in range(2)]
    # sin ancho conocido (ni foto cargada ni EXIF): no hay F, así que tampoco α ni φ
    photos = rc._photo_results(shots, [0.0, 5.0], {}, {}, FOCAL, SENSOR, L, axes, {})
    for p, a in zip(photos, axes):
        assert (p.axis_image_deg, p.axis_view_deg, p.focal_px) == (None, None, None)
        assert p.axis_confidence == "low" and p.s_m == a.s_m
    with_width = rc._photo_results(shots, [0.0, 5.0], {}, {shots[0].path: VIEW_W}, FOCAL, SENSOR, L, axes, {})
    for p in with_width:   # el ancho de la primera foto cargada vale para las demás
        assert None not in (p.axis_image_deg, p.axis_view_deg, p.focal_px) and p.axis_confidence == "high"


def test_warnings_use_the_singular_for_one_photo(tmp_path, wtg, monkeypatch):
    real = rc.photo_axes

    def one_tilted(shots, root_to_tip):
        axes = real(shots, root_to_tip)
        axes[1] = replace(axes[1], axis_view_deg=60.0)
        return axes

    shots = make_face(wtg, "A", "LE")
    base = fake_exif(extra={"LRFTargetDistance": 2.0, "CalibratedFocalLength": 3000.0})   # 0,67 mm/px

    def reader(paths, exiftool, cancel=None):
        out = base(paths, exiftool, cancel)
        out[shots[3].path]["LRFTargetDistance"] = 9.0                                    # 3 mm/px
        return out

    monkeypatch.setattr(rc, "photo_axes", one_tilted)
    s = run(inspection(wtg, shots), tmp_path / "out", exif_reader=reader)[0]
    assert ("1 foto con la cámara a más de 15° de la perpendicular a la pala: medidas poco fiables en ella"
            in s.warnings)
    assert "Resolución menor de 1 px/mm en 1 foto" in s.warnings


# --- revisión final de la rama ------------------------------------------------------------------

def _metres_east(shot: Shot, metres: float) -> None:
    shot.lon += math.degrees(metres / (EARTH_RADIUS_M * math.cos(math.radians(LAT0))))


def test_an_excluded_photo_far_off_does_not_tilt_the_axis_of_the_others(tmp_path, wtg):
    shots = make_face(wtg, "A", "LE", n=8)
    _metres_east(shots[2], 150.0)                    # posición errónea: 150 m al este
    s = run(inspection(wtg, shots), tmp_path / "out", excluded=frozenset({shots[2].path}))[0]
    others = [p for i, p in enumerate(s.photos) if i != 2]
    assert [p.axis_image_deg for p in others] == pytest.approx([0.0] * 7, abs=1.0)
    assert [p.s_m for p in others] == pytest.approx([x.root_m - shots[0].root_m for i, x in enumerate(shots)
                                                     if i != 2], abs=0.05)
    assert all(p.axis_confidence == "high" for p in others)
    assert s.photos[2].axis_confidence == "low"      # medida contra el eje de las demás: 150 m de lado
    assert s.photos[2].center_row_px is None


def test_a_face_whose_axis_fails_gets_low_axis_confidence(tmp_path, wtg, monkeypatch):
    for error in (rc.NoGeometry("sin eje"), np.linalg.LinAlgError("SVD did not converge")):
        def fail(shots, root_to_tip, error=error):
            raise error

        monkeypatch.setattr(rc, "photo_axes", fail)
        res = run(inspection(wtg, make_face(wtg, "A", "LE") + make_face(wtg, "A", "TE")), tmp_path / "out")
        assert [(r.blade, r.face) for r in res] == [("A", "LE"), ("A", "TE")]     # no se pierde nada
        for s in res:
            assert all(p.axis_image_deg is None and p.s_m is None for p in s.photos)
            assert all(p.axis_confidence == "low" for p in s.photos)
            assert s.radius_confidence == "low"


def test_reanchor_keeps_the_flight_radius_of_photos_outside_the_strip():
    s = _synthetic_section()                        # 10 filas por metro, la raíz (s = 0) en la fila 100
    s.photos[2].center_row_px = None                # excluida de la tira, con una s disparatada
    s.photos[2].s_m = 500.0
    s.photos[2].radius_m = 20.0                     # radio del vuelo
    out = reanchor(s, L, 100.0, 100.0 + 10.0 * L)
    assert out.radius_confidence == "high"
    assert out.photos[2].radius_m == 20.0
    assert [p.radius_m for i, p in enumerate(out.photos) if i != 2] == pytest.approx(
        [10.0 * k for k in range(6) if k != 2])
