"""Pruebas de la unión de una cara Single Stop (escena sintética)."""
import cv2
import numpy as np
import pytest

from nexus_desktop.singlestop.geometry import blade_angle_deg, rotate_offsets
from nexus_desktop.singlestop.stitch import BAND_MARGIN, pad_rows, refine_shift, rotate_image, stitch_face
from tests.singlestop_helpers import (
    BLADE_X0, BLADE_X1, SCENE, SCENE_MASK, VIEW_H, VIEW_W, expected_crop, psnr, scene_psnr, seam_error, views,
)


def test_views_follow_the_geometry_conventions():
    _, off = views(SCENE, angle=110, step=200, n=4)
    assert blade_angle_deg(off, root_to_tip=True) == pytest.approx(110.0)


def test_rotate_image_keeps_all_pixels():
    out, mask = rotate_image(np.full((300, 400, 3), 200, np.uint8), 90.0)
    assert out.shape[:2] == (400, 300) and mask.all()


def test_rotate_image_marks_the_empty_corners():
    out, mask = rotate_image(np.full((300, 400, 3), 200, np.uint8), 45.0)
    assert not mask[0, 0] and mask[out.shape[0] // 2, out.shape[1] // 2]
    assert (out[mask > 0] >= 190).all()


def test_vertical_face_is_reassembled():
    imgs, off = views(SCENE, angle=0, step=200, n=8)
    s = stitch_face(imgs, off, 0.0)
    assert abs(s.image.shape[0] - (7 * 200 + 300)) <= 2
    assert s.image.shape == expected_crop(200, 8).shape
    assert psnr(s.image, expected_crop(200, 8)) > 30
    assert s.fine_applied == [True] * 7 and s.warnings == []
    assert s.angle_deg == 0.0


def test_tilted_face_comes_out_vertical_with_tip_up():
    imgs, off = views(SCENE, angle=110, step=200, n=8)
    s = stitch_face(imgs, off, 110.0)
    assert s.image.shape[0] > 3 * s.image.shape[1]
    ys = [c[1] for c in s.centers]
    assert ys == sorted(ys, reverse=True)      # la primera foto (raíz) abajo
    assert np.std([c[0] for c in s.centers]) < 3
    assert np.diff(ys) == pytest.approx([-200] * 7, abs=2)
    assert scene_psnr(s) > 30                  # el contenido es la escena, no solo la forma


@pytest.mark.parametrize("angle", [30, 110])
def test_fine_adjustment_works_on_tilted_faces(angle):
    imgs, off = views(SCENE, angle=angle, step=200, n=8)
    s = stitch_face(imgs, off, float(angle))
    assert sum(s.fine_applied) >= 5 and s.warnings == []
    assert np.diff([c[1] for c in s.centers]) == pytest.approx([-200] * 7, abs=1)


@pytest.mark.parametrize("angle", [30, 110])
def test_fine_adjustment_fixes_a_small_position_error_on_tilted_faces(angle):
    imgs, off = views(SCENE, angle=angle, step=200, n=6)
    off[3] += rotate_offsets(np.array([(0.0, 12.0)]), -angle)[0]   # 12 px a lo largo de la pala
    assert seam_error(stitch_face(imgs, off, float(angle), fine=True)) < 2
    assert seam_error(stitch_face(imgs, off, float(angle), fine=False)) > 8


def test_refine_shift_corrects_a_wrong_expectation():
    imgs, _ = views(SCENE, angle=0, step=200, n=4)
    assert refine_shift(imgs[1], imgs[2], (0.0, -188.0)) == pytest.approx((0.0, -200.0))
    assert refine_shift(imgs[1], imgs[2], (7.0, -212.0)) == pytest.approx((0.0, -200.0))


def test_fine_adjustment_fixes_a_small_position_error():
    imgs, off = views(SCENE, angle=0, step=200, n=6)
    off[3] += (0, 12)                          # error de 12 px en una foto
    assert seam_error(stitch_face(imgs, off, 0.0, fine=True)) < 2
    assert seam_error(stitch_face(imgs, off, 0.0, fine=False)) > 8


def test_fine_adjustment_gives_up_beyond_the_cap():
    imgs, off = views(SCENE, angle=0, step=200, n=6)
    off[3] += (0, 80)
    s = stitch_face(imgs, off, 0.0)
    assert s.fine_applied[2] is False                                          # conserva la geometría
    assert s.centers[3][1] - s.centers[2][1] == pytest.approx(-120.0)


FAR_ERRORS = [(0, 70), (0, -70), (0, 90), (0, 120), (0, -120), (0, 150), (0, -150), (0, 200), (0, -200),
              (60, 0), (150, 0)]   # más allá del tope (40) y del radio de búsqueda (120)


@pytest.mark.parametrize("angle", [0, 30, 110])
def test_errors_beyond_the_cap_never_move_a_photo_to_a_wrong_place(angle):
    # marcas cada 50 px: un error grande deja falsos encajes dentro del tope
    imgs, off = views(SCENE, angle=angle, step=200, n=8)
    rot = [rotate_image(i, angle)[0] for i in imgs]
    ro = rotate_offsets(off, angle)
    for k in range(0, 7, 2):
        truth = ro[k + 1] - ro[k]
        for err in FAR_ERRORS:
            expected = truth + err
            got = refine_shift(rot[k], rot[k + 1], tuple(expected))
            assert got is None or np.allclose(got, truth, atol=1.01) \
                or np.allclose(got, np.round(expected), atol=1.01), (k, err, got)


@pytest.mark.parametrize("angle", [0, 30, 110])
def test_far_errors_in_a_face_end_at_the_true_or_the_geometric_place(angle):
    imgs, off = views(SCENE, angle=angle, step=200, n=8)
    truth = np.diff(rotate_offsets(off, angle), axis=0)
    for err in [(0, 120), (0, -150), (0, 200)]:
        bad = off.copy()
        bad[1::2] += rotate_offsets(np.array([err], dtype=float), -angle)[0]   # fotos 2, 4, 6 y 8
        geom = np.diff(rotate_offsets(bad, angle), axis=0)
        got = np.diff(np.array(stitch_face(imgs, bad, float(angle)).centers), axis=0)
        for k in range(7):                     # cada unión toca una foto movida
            assert np.allclose(got[k], truth[k], atol=1.01) or np.allclose(got[k], geom[k], atol=1.01), \
                (err, k, got[k])


def test_out_of_range_scores_are_ignored(monkeypatch):
    # la correlación con máscara puede dar valores enormes donde la ventana es casi lisa
    imgs, _ = views(SCENE, angle=0, step=200, n=3)
    real = cv2.matchTemplate

    def with_spike(*args, **kwargs):
        res = real(*args, **kwargs)
        r = (res.shape[0] - 1) // 2
        res[r + 10, r] = 5.0                   # corrección falsa de 10 px dentro del tope
        return res

    monkeypatch.setattr(cv2, "matchTemplate", with_spike)
    assert refine_shift(imgs[0], imgs[1], (0.0, -200.0)) == pytest.approx((0.0, -200.0))


def test_featureless_overlap_keeps_geometry():
    flat = [np.full((VIEW_H, VIEW_W, 3), 128, np.uint8) for _ in range(5)]
    off = np.array([(0.0, -200.0 * i) for i in range(5)])
    assert refine_shift(flat[0], flat[1], (0.0, -200.0)) is None
    s = stitch_face(flat, off, 0.0)
    assert s.fine_applied == [False] * 4
    assert np.diff([c[1] for c in s.centers]) == pytest.approx([-200.0] * 4)
    assert s.warnings == ["ajuste fino no aplicado en 4 de 4 uniones"]


def test_fine_disabled_gives_no_warning():
    imgs, off = views(SCENE, angle=0, step=200, n=4)
    s = stitch_face(imgs, off, 0.0, fine=False)
    assert s.fine_applied == [False] * 3 and s.warnings == []


def test_too_small_overlap_keeps_geometry():
    imgs, _ = views(SCENE, angle=0, step=200, n=3)
    assert refine_shift(imgs[0], imgs[1], (0.0, -292.0)) is None


def test_single_photo_is_returned_as_is():
    img = SCENE[:VIEW_H, :VIEW_W].copy()
    s = stitch_face([img], np.zeros((1, 2)), 0.0)
    assert np.array_equal(s.image, img)
    assert s.centers == [pytest.approx(((VIEW_W - 1) / 2, (VIEW_H - 1) / 2))]
    assert s.fine_applied == [] and s.warnings == []


def test_crops_to_the_blade_band_when_masks_are_given():
    imgs, off, masks = views(SCENE, angle=30, step=200, n=6, scene_mask=SCENE_MASK)
    s = stitch_face(imgs, off, 30.0, masks=masks)
    blade_w = BLADE_X1 - BLADE_X0
    assert abs(s.image.shape[1] - blade_w * (1 + 2 * BAND_MARGIN)) <= 4
    for cx, _ in s.centers:                    # la pala está centrada en cada foto
        assert abs(cx - (s.image.shape[1] - 1) / 2) <= 3
    full = stitch_face(imgs, off, 30.0)
    assert full.image.shape[1] > s.image.shape[1]
    assert [c[1] for c in full.centers] == pytest.approx([c[1] for c in s.centers])


def test_masks_may_be_missing_for_some_photos():
    imgs, off, masks = views(SCENE, angle=0, step=200, n=4, scene_mask=SCENE_MASK)
    s = stitch_face(imgs, off, 0.0, masks=[masks[0], None, masks[2], None])
    assert abs(s.image.shape[1] - 200 * (1 + 2 * BAND_MARGIN)) <= 2


def test_masks_without_blade_do_not_crop():
    imgs, off = views(SCENE, angle=0, step=200, n=3)
    empty = [np.zeros((VIEW_H, VIEW_W), np.uint8) for _ in imgs]
    s = stitch_face(imgs, off, 0.0, masks=empty)
    assert s.image.shape[1] == VIEW_W
    assert s.warnings == ["las máscaras no contienen pala: la cara no se recorta"]


def test_mask_of_another_size_is_rejected():
    imgs, off = views(SCENE, angle=0, step=200, n=2)
    with pytest.raises(ValueError, match="máscara de la foto 2"):
        stitch_face(imgs, off, 0.0, masks=[None, np.zeros((10, 10), np.uint8)])


def test_pure_black_details_still_count_for_the_fine_adjustment():
    # la validez sale de la máscara del giro, no del color: marcas negras puras no son vacío
    dark = SCENE.copy()
    dark[(SCENE == (60, 70, 80)).all(axis=2)] = 0
    imgs, off = views(dark, angle=30, step=200, n=4)
    off[2] += rotate_offsets(np.array([(0.0, 12.0)]), -30)[0]
    s = stitch_face(imgs, off, 30.0)
    assert s.fine_applied == [True] * 3
    assert np.diff([c[1] for c in s.centers]) == pytest.approx([-200] * 3, abs=1)


def test_pad_rows_shifts_centers():
    imgs, off = views(SCENE, angle=0, step=200, n=3)
    s = stitch_face(imgs, off, 0.0)
    p = pad_rows(s, 10, 25)
    assert p.image.shape == (s.image.shape[0] + 35, s.image.shape[1], 3)
    assert not p.image[:10].any() and not p.image[-25:].any()
    assert np.array_equal(p.image[10:-25], s.image)
    assert p.centers == [(x, y + 10) for x, y in s.centers]
    assert p.angle_deg == s.angle_deg and p.fine_applied == s.fine_applied


def test_mismatched_inputs_are_rejected():
    imgs, off = views(SCENE, angle=0, step=200, n=3)
    with pytest.raises(ValueError):
        stitch_face(imgs, off[:2], 0.0)
    with pytest.raises(ValueError):
        stitch_face([], np.zeros((0, 2)), 0.0)
