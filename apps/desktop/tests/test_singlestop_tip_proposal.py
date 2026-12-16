"""Propuesta de la punta de la pala sobre la tira Single Stop con el modelo de segmentación."""
from __future__ import annotations

import numpy as np
import pytest

from nexus_desktop.singlestop.tip_proposal import propose_tip_row

BLADE = 200
BACKGROUND = 60


class ThresholdSegmenter:
    """Segmentador falso: la pala son los píxeles de valor BLADE (máscara 0/255 del tamaño de la imagen)."""

    def __init__(self):
        self.shapes = []

    def predict(self, img_bgr: np.ndarray) -> np.ndarray:
        self.shapes.append(img_bgr.shape)
        return np.where(img_bgr[:, :, 0] == BLADE, 255, 0).astype(np.uint8)


def strip(height=400, width=200, blade_rows=None, cols=(80, 120)):
    img = np.full((height, width, 3), BACKGROUND, np.uint8)
    if blade_rows is not None:
        img[blade_rows[0]:blade_rows[1] + 1, cols[0]:cols[1]] = BLADE
    return img


def test_tip_row_is_the_end_of_the_blade_with_the_tip_at_the_top():
    seg = ThresholdSegmenter()
    assert propose_tip_row(strip(blade_rows=(120, 399)), seg, tip_at_top=True) == 120
    assert seg.shapes and all(s[1] == 200 for s in seg.shapes)  # ancho completo, solo el extremo de la punta


def test_tip_row_with_the_tip_at_the_bottom():
    assert propose_tip_row(strip(blade_rows=(0, 279)), ThresholdSegmenter(), tip_at_top=False) == 279


def test_empty_mask_or_no_model_gives_none():
    assert propose_tip_row(strip(), ThresholdSegmenter(), tip_at_top=True) is None
    assert propose_tip_row(strip(blade_rows=(120, 399)), None, tip_at_top=True) is None


@pytest.mark.parametrize("tip_at_top, rows", [(True, (0, 399)), (False, (0, 399)), (False, (100, 399))])
def test_mask_touching_the_tip_end_of_the_strip_gives_none(tip_at_top, rows):
    assert propose_tip_row(strip(blade_rows=rows), ThresholdSegmenter(), tip_at_top=tip_at_top) is None


def test_black_padding_rows_are_not_part_of_the_strip():
    img = strip(blade_rows=(50, 399))
    img[:50] = 0   # filas negras añadidas para incluir la punta: la foto empieza en la 50
    assert propose_tip_row(img, ThresholdSegmenter(), tip_at_top=True) is None
    img = strip(blade_rows=(130, 399))
    img[:50] = 0
    assert propose_tip_row(img, ThresholdSegmenter(), tip_at_top=True) == 130


def test_small_specks_are_ignored():
    img = strip(blade_rows=(120, 399))
    img[20:23, 10:13] = BLADE   # ruido del modelo por encima de la punta
    assert propose_tip_row(img, ThresholdSegmenter(), tip_at_top=True) == 120


def test_segmenter_failure_gives_none():
    class Broken:
        def predict(self, _img):
            raise RuntimeError("onnx")

    assert propose_tip_row(strip(blade_rows=(120, 399)), Broken(), tip_at_top=True) is None


def test_the_window_mask_is_cleaned_to_its_largest_region_before_looking_for_the_tip(monkeypatch):
    from nexus_desktop.singlestop import tip_proposal

    calls = []
    real = tip_proposal.clean_blade_mask

    def spy(mask, anchor=None):
        calls.append(anchor)
        return real(mask, anchor)

    monkeypatch.setattr(tip_proposal, "clean_blade_mask", spy)
    img = strip(blade_rows=(120, 399))
    img[200:240, 90:110] = BACKGROUND   # hueco dentro de la pala: no cambia el extremo
    assert propose_tip_row(img, ThresholdSegmenter(), tip_at_top=True) == 120
    assert calls == [None]
