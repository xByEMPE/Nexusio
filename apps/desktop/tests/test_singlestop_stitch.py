"""Pruebas de la unión de una cara Single Stop (escena sintética)."""
import cv2
import numpy as np
import pytest

import nexus_desktop.singlestop.stitch as stitch_module
from nexus_desktop.singlestop.geometry import blade_angle_deg, rotate_offsets
from nexus_desktop.singlestop.stitch import (
    MASK_MAX_DX_PX, mask_in_photo, pad_rows, refine_shift, rotate_image, stitch_face,
)
from tests.singlestop_helpers import (
    CX, CY0, SCENE, SCENE_MASK, VIEW_H, VIEW_W, across, blade_centres, expected_crop, psnr, scene_psnr, views,
)

SAWTOOTH = [0, 15, -15, 15, -15, 15, -15, 15]      # error lateral de la geometría, foto a foto (px)


def jumps(strip):
    """Mayor salto del centro de la pala entre filas seguidas de la tira (px), entre los centros de la
    primera y la última foto (más allá, el borde inclinado de la foto corta la pala)."""
    ys = [int(round(c[1])) for c in strip.centers]
    c = blade_centres(strip, range(min(ys), max(ys) + 1))
    return float(np.nanmax(np.abs(np.diff(c))))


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


def test_mask_in_photo_undoes_the_rotation():
    _, _, masks = views(SCENE, angle=30, step=200, n=1, scene_mask=SCENE_MASK)
    turned, valid = rotate_image(cv2.cvtColor(masks[0], cv2.COLOR_GRAY2BGR), 30.0)
    back = mask_in_photo(turned[:, :, 0] > 127, 30.0, masks[0].shape)
    inner = np.zeros_like(masks[0], bool)
    inner[5:-5, 5:-5] = True
    assert np.mean((back[inner] > 0) == (masks[0][inner] > 127)) > 0.99


def test_vertical_face_is_reassembled():
    imgs, off = views(SCENE, angle=0, step=200, n=8)
    s = stitch_face(imgs, off, 0.0)
    assert s.image.shape == expected_crop(200, 8).shape
    assert psnr(s.image, expected_crop(200, 8)) > 30
    assert s.fine_applied == [False] * 7 and s.warnings == []       # sin máscaras: solo geometría
    assert s.angle_deg == 0.0 and s.angles == [0.0] * 8


@pytest.mark.parametrize("angle", [30, 110])
def test_tilted_face_comes_out_vertical_with_tip_up(angle):
    imgs, off = views(SCENE, angle=angle, step=200, n=8)
    s = stitch_face(imgs, off, float(angle))
    assert s.image.shape[0] > 3 * s.image.shape[1]
    ys = [c[1] for c in s.centers]
    assert ys == sorted(ys, reverse=True)      # la primera foto (raíz) abajo
    assert np.std([c[0] for c in s.centers]) < 3
    assert np.diff(ys) == pytest.approx([-200] * 7, abs=2)
    assert scene_psnr(s) > 30                  # el contenido es la escena, no solo la forma


@pytest.mark.parametrize("angle", [0, 30, 110])
def test_the_whole_photo_is_kept(angle):
    imgs, off, masks = views(SCENE, angle=angle, step=200, n=6, scene_mask=SCENE_MASK)
    s = stitch_face(imgs, off, float(angle), masks=masks)
    turned = rotate_image(imgs[0], float(angle))[0]
    assert s.image.shape[1] >= turned.shape[1] - 3          # sin recorte a la pala
    assert s.image.shape[0] >= 5 * 200 + turned.shape[0] - 3
    assert scene_psnr(s) > 30


@pytest.mark.parametrize("angle", [0, 30, 110])
def test_the_blade_edges_remove_a_sideways_sawtooth(angle):
    imgs, off, masks = views(SCENE, angle=angle, step=200, n=8, scene_mask=SCENE_MASK)
    bad = across(off, angle, SAWTOOTH)
    geometric = stitch_face(imgs, bad, float(angle), masks=masks, fine=False)
    aligned = stitch_face(imgs, bad, float(angle), masks=masks)
    assert jumps(geometric) >= 10                            # la pala salta de lado en las uniones
    assert jumps(aligned) <= 1.5                             # sigue recta
    assert aligned.fine_applied == [True] * 7 and aligned.warnings == []
    assert np.ptp([c[0] for c in aligned.centers]) <= 2
    assert np.diff([c[1] for c in aligned.centers]) == pytest.approx([-200] * 7, abs=2)   # a lo largo, la geometría
    assert scene_psnr(aligned) > 30


def test_a_sideways_correction_beyond_the_cap_keeps_the_geometry():
    imgs, off, masks = views(SCENE, angle=0, step=200, n=6, scene_mask=SCENE_MASK)
    bad = across(off, 0, [0, 0, 0, MASK_MAX_DX_PX + 40, 0, 0])
    s = stitch_face(imgs, bad, 0.0, masks=masks)
    assert s.fine_applied == [True, True, False, False, True]
    assert s.centers[3][0] - s.centers[2][0] == pytest.approx(MASK_MAX_DX_PX + 40, abs=1)


def test_without_masks_the_geometry_is_kept_and_nothing_is_warned():
    imgs, off = views(SCENE, angle=30, step=200, n=6)
    bad = across(off, 30, SAWTOOTH[:6])
    s = stitch_face(imgs, bad, 30.0, masks=None, fine=True)
    assert s.fine_applied == [False] * 5 and s.warnings == []
    assert np.diff([c[0] for c in s.centers]) == pytest.approx(np.diff(SAWTOOTH[:6]), abs=1)


def test_fine_disabled_is_the_geometry_even_with_masks():
    imgs, off, masks = views(SCENE, angle=30, step=200, n=6, scene_mask=SCENE_MASK)
    bad = across(off, 30, SAWTOOTH[:6])
    s = stitch_face(imgs, bad, 30.0, masks=masks, fine=False)
    plain = stitch_face(imgs, bad, 30.0)
    assert s.fine_applied == [False] * 5 and s.warnings == []
    assert np.array_equal(s.image, plain.image) and s.centers == plain.centers


def test_masks_without_blade_keep_the_geometry_and_warn():
    imgs, off = views(SCENE, angle=0, step=200, n=3)
    empty = [np.zeros((VIEW_H, VIEW_W), np.uint8) for _ in imgs]
    s = stitch_face(imgs, off, 0.0, masks=empty)
    assert s.image.shape[1] == VIEW_W
    assert s.fine_applied == [False, False]
    assert s.warnings == ["ajuste fino no aplicado en 2 de 2 uniones"]


def test_masks_may_be_missing_for_some_photos():
    imgs, off, masks = views(SCENE, angle=0, step=200, n=4, scene_mask=SCENE_MASK)
    bad = across(off, 0, SAWTOOTH[:4])
    s = stitch_face(imgs, bad, 0.0, masks=[masks[0], None, masks[2], masks[3]])
    assert s.fine_applied == [False, False, True]


def test_a_blob_stuck_to_one_edge_in_one_photo_does_not_move_it():
    imgs, off, masks = views(SCENE, angle=0, step=200, n=4, scene_mask=SCENE_MASK)
    masks = [m.copy() for m in masks]
    masks[2][:, 300:360] = 255                 # cielo pegado al borde derecho de la pala, solo aquí
    s = stitch_face(imgs, off, 0.0, masks=masks)
    assert s.fine_applied[1] is False and s.fine_applied[2] is False
    assert np.diff([c[0] for c in s.centers]) == pytest.approx([0, 0, 0], abs=1)


def test_one_edge_is_enough_when_the_other_leaves_the_photo():
    # cerca de la raíz la pala llena la foto: solo se ve un borde
    wide = SCENE.copy()
    wide[:, 550:900] = (215, 220, 225)
    mask = np.zeros(SCENE_MASK.shape, np.uint8)
    mask[:, 350:] = 255
    imgs, off, masks = views(wide, angle=0, step=200, n=5, scene_mask=mask)
    bad = across(off, 0, SAWTOOTH[:5])
    s = stitch_face(imgs, bad, 0.0, masks=masks)
    assert s.fine_applied == [True] * 4
    assert np.ptp([c[0] for c in s.centers]) <= 2


@pytest.mark.parametrize("angle", [30, 110])
def test_photos_at_a_face_end_with_another_heading_are_turned_by_their_own_angle(angle):
    # el dron todavía giraba en las dos primeras fotos: la pala sale inclinada en ellas
    own = [angle + 25.0, angle + 12.0] + [float(angle)] * 4
    imgs, off, masks = views(SCENE, angle=angle, step=200, n=6, scene_mask=SCENE_MASK, angles=own)
    per_photo = stitch_face(imgs, off, float(angle), masks=masks, photo_angles=own)
    single = stitch_face(imgs, off, float(angle), masks=masks)
    assert per_photo.angles == own
    assert scene_psnr(per_photo) > 26          # colocación al píxel entero: medio píxel de error a 135°
    assert scene_psnr(single) < scene_psnr(per_photo) - 8
    assert jumps(per_photo) <= 1.5


def test_step_outside_the_standard_bounds_uses_70_percent_of_the_photo():
    imgs, off = views(SCENE, angle=0, step=200, n=3)
    bad = off.copy()
    bad[1, 1] = -5.0                           # paso de 5 px: menos del 10 % de la foto
    bad[2, 1] = -5.0 - 296.0                   # paso de 296 px: más del 95 %
    s = stitch_face(imgs, bad, 0.0)
    assert np.diff([c[1] for c in s.centers]) == pytest.approx([-0.7 * VIEW_H] * 2, abs=1)
    assert s.warnings == ["paso entre fotos fuera de rango en 2 de 2 uniones: se usó el 70 % de la foto"]


def test_exposure_differences_are_evened_out_on_the_common_zone():
    imgs, off, masks = views(SCENE, angle=0, step=200, n=5, scene_mask=SCENE_MASK)
    imgs = [i.copy() for i in imgs]
    imgs[2] = cv2.subtract(imgs[2], np.full_like(imgs[2], 30))      # la cámara expuso menos esta foto
    for m in (None, masks):
        s = stitch_face(imgs, off, 0.0, masks=m)
        x, y = (int(round(c)) for c in s.centers[2])
        assert abs(float(s.image[y - 20:y + 20, x - 50:x + 50].mean()) - 220) <= 4


def test_seams_are_blended_with_a_linear_ramp(monkeypatch):
    monkeypatch.setattr(stitch_module, "_exposure_offsets", lambda images, *a: np.zeros(len(images)))
    flat = [np.full((VIEW_H, VIEW_W, 3), v, np.uint8) for v in (100, 160)]
    s = stitch_face(flat, np.array([(0.0, 0.0), (0.0, -200.0)]), 0.0)
    rows = s.image[:, VIEW_W // 2, 0].astype(float)
    assert rows[0] == 160 and rows[-1] == 100
    assert np.abs(np.diff(rows)).max() <= 1.5                # sin escalón: pasa de una a otra poco a poco


def test_pure_black_details_are_not_empty():
    # la validez sale de la máscara del giro, no del color: marcas negras puras no son vacío
    dark = SCENE.copy()
    dark[(SCENE == (60, 70, 80)).all(axis=2)] = 0
    imgs, off = views(dark, angle=30, step=200, n=4)
    s = stitch_face(imgs, off, 30.0)
    c0x, c0y = s.centers[0]
    dx, dy = int(round(CX - c0x)), int(round(CY0 - c0y))
    x0, x1 = int(round(c0x)) - 80, int(round(c0x)) + 80
    y0, y1 = int(round(s.centers[-1][1])), int(round(c0y))
    strip_part = s.image[y0:y1, x0:x1]
    scene_part = dark[y0 + dy:y1 + dy, x0 + dx:x1 + dx]
    assert (scene_part.max(axis=2) == 0).sum() > 500
    assert psnr(strip_part, scene_part) > 28


def test_refine_shift_corrects_a_wrong_expectation():
    imgs, _ = views(SCENE, angle=0, step=200, n=4)
    assert refine_shift(imgs[1], imgs[2], (0.0, -188.0)) == pytest.approx((0.0, -200.0))
    assert refine_shift(imgs[1], imgs[2], (7.0, -212.0)) == pytest.approx((0.0, -200.0))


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


def test_featureless_overlap_has_no_refinement():
    flat = [np.full((VIEW_H, VIEW_W, 3), 128, np.uint8) for _ in range(2)]
    assert refine_shift(flat[0], flat[1], (0.0, -200.0)) is None


def test_too_small_overlap_keeps_geometry():
    imgs, _ = views(SCENE, angle=0, step=200, n=3)
    assert refine_shift(imgs[0], imgs[1], (0.0, -292.0)) is None


def test_single_photo_is_returned_as_is():
    img = SCENE[:VIEW_H, :VIEW_W].copy()
    s = stitch_face([img], np.zeros((1, 2)), 0.0)
    assert np.array_equal(s.image, img)
    assert s.centers == [pytest.approx(((VIEW_W - 1) / 2, (VIEW_H - 1) / 2))]
    assert s.fine_applied == [] and s.warnings == []


def test_mask_of_another_size_is_rejected():
    imgs, off = views(SCENE, angle=0, step=200, n=2)
    with pytest.raises(ValueError, match="máscara de la foto 2"):
        stitch_face(imgs, off, 0.0, masks=[None, np.zeros((10, 10), np.uint8)])


def test_pad_rows_shifts_centers():
    imgs, off = views(SCENE, angle=0, step=200, n=3)
    s = stitch_face(imgs, off, 0.0)
    p = pad_rows(s, 10, 25)
    assert p.image.shape == (s.image.shape[0] + 35, s.image.shape[1], 3)
    assert not p.image[:10].any() and not p.image[-25:].any()
    assert np.array_equal(p.image[10:-25], s.image)
    assert p.centers == [(x, y + 10) for x, y in s.centers]
    assert p.angle_deg == s.angle_deg and p.fine_applied == s.fine_applied and p.angles == s.angles


def test_mismatched_inputs_are_rejected():
    imgs, off = views(SCENE, angle=0, step=200, n=3)
    with pytest.raises(ValueError):
        stitch_face(imgs, off[:2], 0.0)
    with pytest.raises(ValueError):
        stitch_face([], np.zeros((0, 2)), 0.0)
    with pytest.raises(ValueError, match="giros"):
        stitch_face(imgs, off, 0.0, photo_angles=[0.0, 0.0])
