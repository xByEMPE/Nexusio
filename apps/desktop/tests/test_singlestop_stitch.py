"""Pruebas de la unión de una cara Single Stop (escena sintética)."""
import math

import cv2
import numpy as np
import pytest

from nexus_desktop.singlestop.geometry import blade_angle_deg, rotate_offsets
from nexus_desktop.singlestop.stitch import (
    BAND_MARGIN, FaceStrip, pad_rows, refine_shift, rotate_image, stitch_face,
)

VIEW_H, VIEW_W = 300, 400
CX, CY0 = 449.5, 2599.5            # centro de la primera vista (raíz) en la escena
BLADE_X0, BLADE_X1 = 350, 550      # columnas de la pala en la escena (ancho 200)


def scene(h=3000, w=900):
    """Fondo con ruido de baja frecuencia y una pala clara vertical con marcas cada 50 px.

    Las marcas varían en largo, grosor y posición para que no sean periódicas.
    Devuelve (imagen BGR, máscara de pala).
    """
    rng = np.random.default_rng(7)
    low = rng.uniform(40, 140, (h // 100, w // 100, 3)).astype(np.float32)
    img = cv2.resize(low, (w, h), interpolation=cv2.INTER_CUBIC)
    img += rng.normal(0, 3, img.shape).astype(np.float32)
    img[:, BLADE_X0:BLADE_X1] = (215, 220, 225)
    for y in range(25, h, 50):
        x0 = BLADE_X0 + int(rng.integers(10, 90))
        x1 = min(BLADE_X1 - 5, x0 + int(rng.integers(30, 100)))
        t = int(rng.integers(2, 7))
        img[y:y + t, x0:x1] = (60, 70, 80)
    mask = np.zeros((h, w), np.uint8)
    mask[:, BLADE_X0:BLADE_X1] = 255
    return np.clip(img, 0, 255).astype(np.uint8), mask


SCENE, SCENE_MASK = scene()


def _view_matrix(angle, cx, cy):
    """Matriz foto -> escena: la dirección raíz→punta (arriba en la escena) queda a `angle` en la foto."""
    a = math.radians(angle)
    c, s = math.cos(a), math.sin(a)
    pcx, pcy = (VIEW_W - 1) / 2, (VIEW_H - 1) / 2
    return np.array([[c, s, cx - c * pcx - s * pcy],
                     [-s, c, cy + s * pcx - c * pcy]], np.float64)


def views(scene_img, angle, step, n, scene_mask=None):
    """n fotos 400×300 a lo largo de la pala, de la raíz a la punta.

    Los desplazamientos son los teóricos, en coordenadas de la foto sin girar (x derecha,
    y abajo), como `geometry.image_offsets`. Con `scene_mask` devuelve también las máscaras.
    """
    a = math.radians(angle)
    imgs, masks, off = [], [], []
    for i in range(n):
        m = _view_matrix(angle, CX, CY0 - step * i)
        flags = cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP
        imgs.append(cv2.warpAffine(scene_img, m, (VIEW_W, VIEW_H), flags=flags))
        if scene_mask is not None:
            masks.append(cv2.warpAffine(scene_mask, m, (VIEW_W, VIEW_H), flags=flags))
        off.append((step * i * math.sin(a), -step * i * math.cos(a)))
    off = np.array(off, dtype=float)
    if scene_mask is not None:
        return imgs, off, masks
    return imgs, off


def expected_crop(step, n):
    """Lo que debe dar la unión de `views(SCENE, 0, step, n)`."""
    top = int(CY0 - step * (n - 1) - (VIEW_H - 1) / 2)
    left = int(CX - (VIEW_W - 1) / 2)
    return SCENE[top:top + step * (n - 1) + VIEW_H, left:left + VIEW_W]


def psnr(a, b):
    mse = np.mean((a.astype(np.float64) - b.astype(np.float64)) ** 2)
    return float("inf") if mse == 0 else 10 * math.log10(255 ** 2 / mse)


def seam_error(strip: FaceStrip, band=30, search=20):
    """Mayor desplazamiento vertical (px) de una franja de la tira respecto a la escena.

    Solo para caras a 0°. La tira se alinea con la escena por el centro de la primera foto,
    que nunca se mueve; cada franja de `band` filas se compara con la escena desplazada.
    """
    img = strip.image.astype(np.float32)
    c0x, c0y = strip.centers[0]
    dx = int(round(CX - c0x))
    dy0 = int(round(CY0 - c0y))
    h, w = img.shape[:2]
    worst = 0
    for r in range(0, h - band, band):
        part = img[r:r + band]
        if (part.max(axis=2) == 0).mean() > 0.2:
            continue
        errs = []
        for d in range(-search, search + 1):
            y = r + dy0 + d
            ref = SCENE[y:y + band, dx:dx + w].astype(np.float32)
            errs.append(np.abs(part - ref).mean())
        worst = max(worst, abs(int(np.argmin(errs)) - search))
    return worst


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


@pytest.mark.parametrize("angle", [0, 30, 110])
def test_errors_beyond_the_cap_never_move_a_photo_to_a_wrong_place(angle):
    # marcas cada 50 px: un error de 70 o 120 px deja un falso encaje dentro del tope
    imgs, off = views(SCENE, angle=angle, step=200, n=8)
    rot = [rotate_image(i, angle)[0] for i in imgs]
    ro = rotate_offsets(off, angle)
    for k in range(0, 7, 2):
        truth = ro[k + 1] - ro[k]
        for err in [(0, 70), (0, -70), (0, 90), (0, 120), (60, 0)]:
            got = refine_shift(rot[k], rot[k + 1], tuple(truth + err))
            assert got is None or np.allclose(got, truth, atol=1.01), (k, err, got)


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
