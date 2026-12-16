"""Limpieza de la máscara del modelo y comprobación con la geometría de Single Stop (máscaras sintéticas)."""
from __future__ import annotations

import math
import threading

import cv2
import numpy as np
import pytest

from nexus_desktop.domain.reconstruction import load_image
from nexus_desktop.singlestop import reconstruct as rc
from nexus_desktop.singlestop.mask_check import (
    ANCHOR_REACH, MAX_COVERAGE, MAX_TILT_DEG, MIN_COVERAGE, NO_DIRECTION, MaskCheck, check_blade_mask,
    clean_blade_mask,
)
from nexus_desktop.singlestop.reconstruct import reconstruct_single_stop
from nexus_desktop.singlestop.stitch import rotate_image
from tests.test_singlestop_reconstruct import EXIFTOOL, L, BrightSegmenter, fake_exif, inspection, make_face

H, W = 480, 360
CENTRE = ((W - 1) / 2, (H - 1) / 2)


def blank() -> np.ndarray:
    return np.zeros((H, W), np.uint8)


def band(angle_deg=0.0, length=400, width=80, centre=CENTRE, shape=(H, W)) -> np.ndarray:
    """Pala recta: rectángulo de `length` × `width` girado `angle_deg` respecto a la vertical."""
    mask = np.zeros(shape, np.uint8)
    box = cv2.boxPoints((centre, (width, length), angle_deg))
    cv2.fillPoly(mask, [np.round(box).astype(np.int32)], 255)
    return mask


def regions(mask: np.ndarray) -> int:
    return cv2.connectedComponents((mask > 0).astype(np.uint8), connectivity=8)[0] - 1


# --- clean_blade_mask --------------------------------------------------------------------------------

def test_clean_keeps_the_blade_without_specks_and_fills_its_holes():
    full = band()
    mask = full.copy()
    cv2.circle(mask, (int(CENTRE[0]), 150), 15, 0, -1)          # hueco dentro de la pala
    cv2.circle(mask, (30, 40), 10, 255, -1)                     # manchas sueltas
    cv2.rectangle(mask, (300, 400), (340, 430), 255, -1)
    out = clean_blade_mask(mask, CENTRE)
    assert out.dtype == np.uint8 and out.shape == mask.shape and set(np.unique(out)) <= {0, 255}
    assert regions(out) == 1
    assert np.array_equal(out, full)                            # sin manchas, sin hueco, misma pala
    assert np.count_nonzero(out) >= np.count_nonzero(mask & full)
    assert np.array_equal(clean_blade_mask(mask), full)         # sin ancla: la mayor


def test_clean_with_anchor_keeps_the_region_through_the_centre_and_without_it_the_largest():
    mask = blank()
    mask[:, :100] = 255                                         # la mayor, lejos del centro
    centre_band = band(length=280, width=40)
    mask |= centre_band
    assert np.array_equal(clean_blade_mask(mask, CENTRE), centre_band)
    largest = blank()
    largest[:, :100] = 255
    assert np.array_equal(clean_blade_mask(mask, None), largest)


def test_clean_takes_the_nearest_region_within_reach_when_none_contains_the_anchor():
    near = band(width=40, centre=(CENTRE[0] + 35, CENTRE[1]))   # borde a 15 px del centro
    far = band(width=50, centre=(CENTRE[0] + 150, CENTRE[1]))
    assert 15 < ANCHOR_REACH * min(H, W)
    assert np.array_equal(clean_blade_mask(near | far, CENTRE), near)


def test_clean_gives_an_empty_mask_with_no_region_near_the_anchor_or_an_empty_input():
    mask = blank()
    mask[:, :60] = 255                                          # a 120 px del centro
    assert not clean_blade_mask(mask, CENTRE).any()
    assert not clean_blade_mask(mask, (-500.0, -500.0)).any()   # ancla fuera de la imagen
    assert not clean_blade_mask(blank(), CENTRE).any()
    assert not clean_blade_mask(blank()).any()


# --- check_blade_mask --------------------------------------------------------------------------------

def test_vertical_blade_through_the_centre_is_ok():
    check = check_blade_mask(band())
    assert isinstance(check, MaskCheck)
    assert check.ok and check.reason is None
    assert check.tilt_deg == pytest.approx(0.0, abs=1.0)
    assert check.coverage == pytest.approx(400 * 80 / (H * W), rel=0.05)


def test_blade_tilted_10_degrees_is_ok_and_35_degrees_is_not():
    ten = check_blade_mask(band(10.0))
    assert ten.ok and ten.tilt_deg == pytest.approx(10.0, abs=1.5)
    assert check_blade_mask(band(10.0, length=1200)).ok
    tilted = check_blade_mask(band(35.0))                       # extremos dentro de la foto
    assert not tilted.ok and tilted.reason
    assert tilted.tilt_deg == pytest.approx(35.0, abs=1.5)
    crossing = check_blade_mask(band(35.0, length=1200))        # cruza la foto
    assert not crossing.ok and crossing.reason
    assert crossing.tilt_deg == pytest.approx(35.0, abs=1.5)
    assert MAX_TILT_DEG == 20.0


def test_blade_off_the_centre_is_not_ok():
    check = check_blade_mask(band(centre=(CENTRE[0] + 110, CENTRE[1])))
    assert not check.ok and check.reason


def test_empty_and_all_white_masks_are_not_ok():
    empty = check_blade_mask(blank())
    assert not empty.ok and empty.reason and empty.coverage == 0.0 and empty.tilt_deg is None
    white = check_blade_mask(np.full((H, W), 255, np.uint8))
    assert not white.ok and white.reason and white.coverage == pytest.approx(1.0)
    assert (MIN_COVERAGE, MAX_COVERAGE) == (0.02, 0.90)


def test_round_blob_in_the_centre_is_not_ok():
    mask = blank()
    cv2.circle(mask, (int(CENTRE[0]), int(CENTRE[1])), 60, 255, -1)
    check = check_blade_mask(mask)
    assert not check.ok and check.reason


def test_blob_wider_than_tall_is_not_ok_unless_it_crosses_the_photo():
    wide = blank()
    wide[200:280, 60:300] = 255                                 # mancha ancha por el centro
    assert not check_blade_mask(wide).ok
    full_height = blank()
    full_height[:, W // 3:2 * W // 3] = 255                     # todo el alto y un tercio del ancho
    check = check_blade_mask(full_height)
    assert check.ok, check


def test_wide_blade_crossing_the_photo_from_top_to_bottom_is_ok_and_the_same_without_crossing_is_not():
    wide = np.zeros((300, 400), np.uint8)
    wide[:, 60:340] = 255                                       # cerca de la raíz: casi tan ancha como alta
    check = check_blade_mask(wide)
    assert check.ok, check
    assert check.tilt_deg == pytest.approx(0.0, abs=1.0)
    square = np.zeros((300, 400), np.uint8)
    square[40:260, 90:310] = 255                                # igual de ancha, sin cruzar la foto
    check = check_blade_mask(square)
    assert not check.ok and check.reason and check.tilt_deg is None


def test_wide_vertical_blade_filling_most_of_the_frame_width_is_ok():
    mask = blank()
    mask[:, 30:330] = 255                                       # 300 de 360 px de ancho, todo el alto
    check = check_blade_mask(mask)
    assert check.ok, check
    assert check.tilt_deg == pytest.approx(0.0, abs=1.0)


def test_wide_blade_leaning_35_degrees_with_its_edges_visible_is_not_ok():
    shape = (480, 640)
    centre = ((shape[1] - 1) / 2, (shape[0] - 1) / 2)
    mask = band(35.0, length=1200, width=200, centre=centre, shape=shape)   # cruza la foto de arriba abajo
    rows = [np.flatnonzero(r) for r in mask]
    assert all(r.size and r[0] > 0 and r[-1] < shape[1] - 1 for r in rows)   # los dos bordes a la vista
    check = check_blade_mask(mask)
    assert not check.ok and check.reason
    assert check.tilt_deg == pytest.approx(35.0, abs=3.0)


def _left_limited(right_lean_deg: float) -> np.ndarray:
    """Pala que toca el límite izquierdo en todas las filas; su borde derecho, inclinado `right_lean_deg`."""
    mask = blank()
    shift = math.tan(math.radians(right_lean_deg)) * (H - 1) / 2
    top, bottom = CENTRE[0] + 20 - shift, CENTRE[0] + 20 + shift
    cv2.fillPoly(mask, [np.round(np.array([(0, 0), (top, 0), (bottom, H - 1), (0, H - 1)])).astype(np.int32)], 255)
    return mask


def test_blade_touching_the_left_limit_is_checked_on_its_right_edge():
    straight = check_blade_mask(_left_limited(0.0))
    assert straight.ok, straight
    assert straight.tilt_deg == pytest.approx(0.0, abs=1.0)
    leaning = check_blade_mask(_left_limited(30.0))
    assert not leaning.ok and leaning.reason
    assert leaning.tilt_deg == pytest.approx(30.0, abs=3.0)


def test_region_of_8_rows_has_no_defined_direction():
    mask = np.zeros((120, 120), np.uint8)
    mask[56:64, 30:90] = 255                                    # por el centro, 8 filas, 4 % de la foto
    check = check_blade_mask(mask)
    assert not check.ok and check.reason == NO_DIRECTION and check.tilt_deg is None


def test_blade_filling_the_frame_from_top_to_bottom_with_no_edge_visible_is_ok_without_tilt():
    mask = np.full((150, 600), 255, np.uint8)                   # de lado a lado en casi todas las filas
    mask[10:29, :280] = 0                                       # 19 filas con bordes (menos de las 20 necesarias)
    mask[10:29, 320:] = 0
    check = check_blade_mask(mask)
    assert check.coverage <= MAX_COVERAGE
    assert check.ok, check
    assert check.tilt_deg is None
    short = mask.copy()
    short[:5] = 0                                               # sin llegar arriba: no llena la foto
    check = check_blade_mask(short)
    assert not check.ok and check.reason == NO_DIRECTION


def _turned_valid(angle_deg: float) -> np.ndarray:
    return rotate_image(np.zeros((750, 1000), np.uint8), angle_deg)[1]


@pytest.mark.parametrize("angle", [20.0, 45.0, 160.0])
def test_band_across_the_turned_photo_is_not_ok(angle):
    """Banda horizontal por el centro, de lado a lado (25 % del alto): los lados inclinados de la zona
    válida no son su borde de arriba ni de abajo."""
    valid = _turned_valid(angle)
    h = valid.shape[0]
    mask = np.zeros_like(valid)
    mask[int((h - 1) / 2 - 0.125 * h):int((h - 1) / 2 + 0.125 * h)] = 255
    check = check_blade_mask(mask & valid, valid)
    assert not check.ok and check.reason


def test_mask_over_the_lower_three_quarters_of_a_turned_photo_is_not_ok():
    valid = _turned_valid(20.0)
    rows = np.flatnonzero(valid.any(axis=1))
    forest = valid.copy()
    forest[:int(rows[0] + 0.25 * (rows[-1] - rows[0]))] = 0
    check = check_blade_mask(forest, valid)
    assert check.coverage <= MAX_COVERAGE
    assert not check.ok and check.reason


def test_coverage_is_measured_on_the_valid_zone_of_the_turned_photo():
    _turned, valid = rotate_image(np.zeros((300, 400), np.uint8), 30.0)
    shape = valid.shape
    blade = band(length=300, width=100, centre=((shape[1] - 1) / 2, (shape[0] - 1) / 2), shape=shape) & valid
    check = check_blade_mask(blade, valid)
    assert check.ok, check
    assert check.coverage == pytest.approx(np.count_nonzero(blade) / np.count_nonzero(valid), rel=1e-6)
    whole = check_blade_mask(valid.copy(), valid)               # toda la foto marcada como pala
    assert whole.coverage == pytest.approx(1.0) and not whole.ok
    assert np.count_nonzero(valid) / valid.size < MAX_COVERAGE  # sin `valid` no llegaría al tope


# --- reconstrucción ----------------------------------------------------------------------------------

BAD_PHOTO = 2


class BadOnePhoto(BrightSegmenter):
    """Como BrightSegmenter, pero en las fotos `bad` marca toda la imagen como pala."""

    def __init__(self, bad=(BAD_PHOTO,)):
        super().__init__()
        self.bad = set(bad)

    def predict(self, img):
        n = len(self.seen)
        mask = super().predict(img)
        return np.full_like(mask, 255) if n in self.bad else mask


def reconstruct(wtg, out, segmenter, messages=None):
    insp = inspection(wtg, make_face(wtg, "A", "LE", angle=30.0))
    return reconstruct_single_stop(insp, L, segmenter, EXIFTOOL, out,
                                   (lambda m, f: messages.append(m)) if messages is not None else (lambda *_: None),
                                   threading.Event(), exif_reader=fake_exif())[0]


def same_strip(a, b) -> None:
    assert np.array_equal(load_image(a.strip_path), load_image(b.strip_path))
    assert a.chord["image_centers"] == b.chord["image_centers"]
    assert a.calibration == b.calibration


@pytest.fixture
def wtg(tmp_path):
    return tmp_path / "T 01"


def test_a_bad_mask_is_left_out_with_one_warning_and_the_rest_of_the_face_is_unchanged(tmp_path, wtg, monkeypatch):
    messages = []
    bad = reconstruct(wtg, tmp_path / "bad", BadOnePhoto(), messages)
    warning = "A/LE: en 1 foto no se reconoció bien la pala; se unen solo con su posición."
    assert [m for m in messages if "no se reconoció bien la pala" in m] == [warning]
    assert bad.warnings.count(warning) == 1

    real_stitch = rc.stitch_face
    seen = {}

    def without_that_mask(images, offsets, angle_deg, masks=None, **kw):
        masks = list(masks)
        assert masks[BAD_PHOTO] is not None
        masks[BAD_PHOTO] = None
        seen["masks"] = masks
        return real_stitch(images, offsets, angle_deg, masks, **kw)

    monkeypatch.setattr(rc, "stitch_face", without_that_mask)
    reference = reconstruct(wtg, tmp_path / "ref", BrightSegmenter())
    assert seen["masks"][BAD_PHOTO] is None
    same_strip(bad, reference)


def test_good_masks_give_the_same_strip_as_without_cleaning_or_checking(tmp_path, wtg, monkeypatch):
    messages = []
    checked = reconstruct(wtg, tmp_path / "checked", BrightSegmenter(), messages)
    assert not any("no se reconoció bien la pala" in m for m in messages)
    monkeypatch.setattr(rc, "clean_blade_mask", lambda mask, anchor=None: mask)
    monkeypatch.setattr(rc, "check_blade_mask", lambda mask, valid=None: MaskCheck(True, None, 0.0, 0.5))
    same_strip(checked, reconstruct(wtg, tmp_path / "raw", BrightSegmenter()))


def test_all_masks_bad_joins_the_face_as_without_a_model_and_says_so(tmp_path, wtg):
    messages = []
    bad = reconstruct(wtg, tmp_path / "bad", BadOnePhoto(bad=range(6)), messages)
    assert [m for m in messages if "no se reconoció bien la pala" in m] == [
        "A/LE: en las 6 fotos no se reconoció bien la pala; se unen solo con su posición, sin ajuste fino."]
    same_strip(bad, reconstruct(wtg, tmp_path / "none", None))


def test_all_discarded_warning_in_singular_and_plural():
    assert rc.all_masks_discarded("B/TE", 1) == \
        "B/TE: en la foto no se reconoció bien la pala; se une solo con su posición, sin ajuste fino."
    assert rc.all_masks_discarded("B/TE", 6) == \
        "B/TE: en las 6 fotos no se reconoció bien la pala; se unen solo con su posición, sin ajuste fino."
