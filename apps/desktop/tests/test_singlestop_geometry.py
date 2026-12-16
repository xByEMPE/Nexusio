"""Pruebas de la geometría Single Stop."""
import math
from pathlib import Path

import numpy as np
import pytest

from nexus_desktop.singlestop.geometry import (
    EARTH_RADIUS_M, NoGeometry, axis_angle_deg, blade_angle_deg, blade_axis, camera_axes, enu, fit_calibration,
    image_offsets, look_points, photo_axes, photo_layout, root_distances_from_path, rotate_offsets, shot_gsd_mm_px,
    turning_photos, usable_roll,
)
from nexus_desktop.singlestop.model import Shot


def shot(i, lat, lon, alt, yaw, pitch, dist=10.0, root=None, roll=None):
    return Shot(path=Path(f"{i}.jpg"), blade="A", face="LE", order=i, lat=lat, lon=lon, alt_m=alt,
                yaw_deg=yaw, pitch_deg=pitch, distance_m=dist, distance_kind="measured", root_m=root,
                roll_deg=roll)


def test_vertical_blade_moves_up_in_image():
    shots = [shot(i, 20.0, -100.0, 50 + 3 * i, 0, 0) for i in range(4)]
    off = image_offsets(shots, f_px=1000.0)
    assert off[:, 0] == pytest.approx([0, 0, 0, 0], abs=1e-6)
    assert off[:, 1] == pytest.approx([0, -300, -600, -900])
    assert blade_angle_deg(off, root_to_tip=True) == pytest.approx(0.0, abs=1e-6)


def test_horizontal_blade_is_rotated_to_vertical():
    shots = [shot(i, 20.0, -100.0 + i * 3 / 104_605.0, 50.0, 0, 0) for i in range(4)]
    off = image_offsets(shots, 1000.0)
    ang = blade_angle_deg(off, root_to_tip=True)
    assert ang == pytest.approx(90.0, abs=0.5)
    rot = rotate_offsets(off, ang)
    assert rot[:, 0] == pytest.approx([0, 0, 0, 0], abs=1.0)
    assert rot[-1, 1] < rot[0, 1]


def test_tip_to_root_face_still_puts_tip_up():
    shots = [shot(i, 20.0, -100.0, 80 - 3 * i, 0, 0) for i in range(4)]
    rot = rotate_offsets(image_offsets(shots, 1000.0), blade_angle_deg(image_offsets(shots, 1000.0), root_to_tip=False))
    assert rot[0, 1] < rot[-1, 1]


def test_looking_down_uses_the_tilted_up_axis():
    right, up = camera_axes(0.0, -90.0)
    assert right == pytest.approx([1, 0, 0])
    assert up == pytest.approx([0, 1, 0], abs=1e-9)


def test_same_position_has_no_geometry():
    with pytest.raises(NoGeometry):
        blade_angle_deg(image_offsets([shot(i, 20.0, -100.0, 50.0, 0, 0) for i in range(3)], 1000.0), True)


def test_missing_position_in_most_photos_has_no_geometry():
    shots = [shot(0, 20.0, -100.0, 50.0, 0, 0)] + [shot(i, None, None, None, 0, 0) for i in (1, 2)]
    with pytest.raises(NoGeometry):
        image_offsets(shots, 1000.0)


def test_gsd():
    assert shot_gsd_mm_px(10.0, 50.0, 35.9, 8192) == pytest.approx(0.8765, abs=1e-3)


def test_fit_calibration():
    root_row, tip_row, mm = fit_calibration([900.0, 600.0, 300.0], [10.0, 40.0, 70.0], 82.0)
    assert mm == pytest.approx(100.0)
    assert root_row == pytest.approx(1000.0)
    assert tip_row == pytest.approx(180.0)


def test_root_distances_from_path_split_the_overshoot():
    shots = [shot(i, 20.0, -100.0, 50 + 10 * i, 0, 0) for i in range(10)]
    r = root_distances_from_path(shots, 82.0, root_to_tip=True)
    assert r[0] == pytest.approx(-4.0, abs=0.05)
    assert r[-1] == pytest.approx(86.0, abs=0.05)


def _climb(yaws):
    return [shot(i, 20.0, -100.0, 50 + 3 * i, y, 0) for i, y in enumerate(yaws)]


def test_yaw_wraps_around_north():
    a = image_offsets(_climb([359, 1, 0, 2]), 1000.0)
    b = image_offsets(_climb([0.5] * 4), 1000.0)
    assert a == pytest.approx(b, abs=1.0)


def test_yaw_wraps_around_south():
    a = image_offsets(_climb([179, -179, 180, -178]), 1000.0)
    b = image_offsets(_climb([180.5] * 4), 1000.0)
    assert a == pytest.approx(b, abs=1.0)


def test_missing_middle_photo_gets_average_offset():
    shots = _climb([0, 0, 0])
    shots[1].lat = shots[1].lon = shots[1].alt_m = None
    off = image_offsets(shots, 1000.0)
    assert off[1] == pytest.approx((off[0] + off[2]) / 2, abs=1e-6)


def test_root_distances_tip_to_root_are_mirrored():
    shots = [shot(i, 20.0, -100.0, 50 + 10 * i, 0, 0) for i in range(10)]
    r = root_distances_from_path(shots, 82.0, root_to_tip=False)
    assert r[0] == pytest.approx(86.0, abs=0.05)
    assert r[-1] == pytest.approx(-4.0, abs=0.05)


def test_fit_calibration_needs_two_points():
    with pytest.raises(NoGeometry):
        fit_calibration([900.0], [10.0], 82.0)


@pytest.mark.parametrize("alt", [0.0, 120.0])
def test_photo_with_gps_at_zero_counts_as_missing_and_is_interpolated(alt):
    clean = image_offsets(_climb([0, 0, 0, 0]), 1000.0)
    shots = _climb([0, 0, 0, 0])
    shots[2].lat, shots[2].lon, shots[2].alt_m = 0.0, 0.0, alt
    assert image_offsets(shots, 1000.0) == pytest.approx(clean, abs=1e-6)


def test_gps_at_zero_in_most_photos_has_no_geometry():
    shots = _climb([0, 0, 0, 0, 0])
    for s in shots[1:4]:
        s.lat, s.lon, s.alt_m = 0.0, 0.0, 0.0
    with pytest.raises(NoGeometry):
        image_offsets(shots, 1000.0)
    with pytest.raises(NoGeometry):
        root_distances_from_path(shots, 82.0, root_to_tip=True)


def test_root_distances_ignore_a_photo_with_gps_at_zero():
    clean = [shot(i, 20.0, -100.0, 50 + 10 * i, 0, 0) for i in range(10)]
    shots = [shot(i, 20.0, -100.0, 50 + 10 * i, 0, 0) for i in range(10)]
    shots[4].lat, shots[4].lon, shots[4].alt_m = 0.0, 0.0, 0.0
    assert root_distances_from_path(shots, 82.0, True) == pytest.approx(
        root_distances_from_path(clean, 82.0, True))


def test_equator_or_meridian_alone_is_a_valid_position():
    shots = [shot(i, 0.0, -100.0, 50 + 3 * i, 0, 0) for i in range(4)]
    assert image_offsets(shots, 1000.0)[:, 1] == pytest.approx([0, -300, -600, -900])


def _diagonal(yaws, east_m=2.0, up_m=2.0):
    """Fotos a lo largo de una pala inclinada (sube hacia el este) con el rumbo de cada una."""
    return [shot(i, 20.0, -100.0 + i * east_m / 104_605.0, 50.0 + up_m * i, y, 0) for i, y in enumerate(yaws)]


def test_blade_axis_follows_the_photos_and_the_face_direction():
    shots = _diagonal([0] * 5)
    c = enu(shots)
    assert blade_axis(c, root_to_tip=True) == pytest.approx([0.7071, 0, 0.7071], abs=1e-3)
    assert blade_axis(c, root_to_tip=False) == pytest.approx([-0.7071, 0, -0.7071], abs=1e-3)
    with pytest.raises(NoGeometry):
        blade_axis(c[:1].repeat(3, axis=0), True)


def test_axis_angle_matches_the_face_angle_and_depends_on_the_heading():
    axis = np.array([math.sqrt(0.5), 0.0, math.sqrt(0.5)])
    assert axis_angle_deg(axis, 0.0, 0.0) == pytest.approx(45.0)
    assert axis_angle_deg(axis, 30.0, 0.0) == pytest.approx(math.degrees(math.atan(math.cos(math.radians(30)))))
    assert axis_angle_deg(np.array([0.0, 0.0, 1.0]), 70.0, 0.0) == pytest.approx(0.0)   # vertical: igual con todo rumbo
    with pytest.raises(NoGeometry):
        axis_angle_deg(np.array([0.0, 1.0, 0.0]), 0.0, 0.0)       # la pala va hacia la cámara


def test_photo_layout_is_image_offsets_when_all_photos_look_the_same_way():
    shots = _diagonal([10] * 5)
    layout = photo_layout(shots, 1000.0, root_to_tip=True)
    assert layout.offsets == pytest.approx(image_offsets(shots, 1000.0), abs=1e-6)
    assert layout.angle_deg == pytest.approx(blade_angle_deg(layout.offsets, True), abs=0.01)
    assert layout.photo_angles == pytest.approx([layout.angle_deg] * 5)
    assert turning_photos(layout, 25.0) == []


def test_a_photo_taken_while_turning_gets_its_own_angle_and_place():
    shots = _diagonal([60, 30, 0, 0, 0, 0])
    layout = photo_layout(shots, 1000.0, root_to_tip=True)
    axis = blade_axis(enu(shots), True)
    assert layout.photo_angles == pytest.approx([axis_angle_deg(axis, y, 0.0) for y in (60, 30, 0, 0, 0, 0)])
    assert layout.photo_angles[0] != pytest.approx(layout.angle_deg, abs=5)
    assert turning_photos(layout, 25.0) == [0, 1]
    # se coloca donde miraba (10 m por delante en su dirección), no donde estaba el dron
    straight = photo_layout(_diagonal([0] * 6), 1000.0, root_to_tip=True)
    looked = 1000.0 * (math.sin(math.radians(30)))                 # px hacia la derecha a 10 m
    assert layout.offsets[1][0] - layout.offsets[0][0] == pytest.approx(
        straight.offsets[1][0] - straight.offsets[0][0] - 1000.0 * math.sin(math.radians(60)) + looked, abs=1e-6)


def test_turning_photos_wrap_around_north():
    layout = photo_layout(_diagonal([350, 355, 5, 0, 2]), 1000.0, root_to_tip=True)
    assert turning_photos(layout, 25.0) == []


def test_root_distances_follow_where_the_photos_look_when_the_drone_turns_in_place():
    # las tres primeras fotos: el dron gira sin moverse y la cámara barre la pala (horizontal, hacia el este)
    yaws = [-30, -15, 0, 0, 0, 0]
    east = [0, 0, 0, 3, 6, 9]
    shots = [shot(i, 20.0, -100.0 + e / 104_605.0, 50.0, y, 0) for i, (y, e) in enumerate(zip(yaws, east))]
    looks = look_points(shots)
    assert looks[:3, 0] == pytest.approx([0, 10 * (math.sin(math.radians(-15)) + 0.5), 5.0], abs=1e-3)
    roots = root_distances_from_path(shots, 82.0, root_to_tip=True)
    axis = (looks[-1] - looks[0]) / np.linalg.norm(looks[-1] - looks[0])
    assert np.diff(roots) == pytest.approx(np.diff(looks @ axis), abs=1e-6)
    assert np.diff(roots)[:2] == pytest.approx([2.5, 2.6], abs=0.05)       # el dron no se movió
    still = [shot(i, 20.0, -100.0 + e / 104_605.0, 50.0, 0, 0) for i, e in enumerate(east)]
    assert look_points(still) == pytest.approx(enu(still), abs=1e-9)        # mirando igual: el recorrido del dron


@pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf")])
def test_a_photo_with_an_invalid_distance_is_interpolated_not_the_whole_face_lost(bad):
    # un fallo del láser en una foto (distancia 0) no debe dejar la cara sin geometría
    yaws = [-30, -15, 0, 0, 0, 0]
    east = [0, 0, 0, 3, 6, 9]
    good = [shot(i, 20.0, -100.0 + e / 104_605.0, 50.0, y, 0) for i, (y, e) in enumerate(zip(yaws, east))]
    broken = [shot(i, 20.0, -100.0 + e / 104_605.0, 50.0, y, 0) for i, (y, e) in enumerate(zip(yaws, east))]
    broken[3].distance_m = bad                 # entre dos fotos a 10 m: se interpola a 10 m
    assert photo_layout(broken, 1000.0, True).offsets == pytest.approx(photo_layout(good, 1000.0, True).offsets)
    assert look_points(broken) == pytest.approx(look_points(good))          # no cae al recorrido del dron
    assert root_distances_from_path(broken, 82.0, True) == pytest.approx(root_distances_from_path(good, 82.0, True))


# ---------------------------------------------------------------- alabeo, eje robusto y ángulos por foto

M_PER_DEG_LAT = math.radians(1.0) * EARTH_RADIUS_M
M_PER_DEG_LON = M_PER_DEG_LAT * math.cos(math.radians(20.0))


def _along(n, step_m, east=0.0, north=0.0, up=1.0, yaw=0.0, pitch=0.0, dist=10.0, roll=None):
    """Fotos cuyo dron avanza `step_m` por foto en la dirección (este, norte, arriba) dada."""
    return [shot(i, 20.0 + i * step_m * north / M_PER_DEG_LAT, -100.0 + i * step_m * east / M_PER_DEG_LON,
                 50.0 + i * step_m * up, yaw, pitch, dist=dist, roll=roll) for i in range(n)]


def test_camera_axes_without_roll_are_unchanged():
    for yaw, pitch in [(0, 0), (37, -12), (200, 25), (-90, -90)]:
        psi, theta = math.radians(yaw), math.radians(pitch)
        right = [math.cos(psi), -math.sin(psi), 0.0]
        up = [-math.sin(psi) * math.sin(theta), -math.cos(psi) * math.sin(theta), math.cos(theta)]
        for r, u in (camera_axes(yaw, pitch), camera_axes(yaw, pitch, 0.0)):
            assert r == pytest.approx(right, abs=1e-12)
            assert u == pytest.approx(up, abs=1e-12)


def test_positive_roll_drops_the_right_side():
    right, up = camera_axes(0.0, 0.0, 10.0)         # mirando al norte, horizontal, alabeo +10
    assert right[2] < 0
    assert right[2] == pytest.approx(-math.sin(math.radians(10)))
    assert float(right @ up) == pytest.approx(0.0, abs=1e-12)
    assert np.linalg.norm(right) == pytest.approx(1.0) and np.linalg.norm(up) == pytest.approx(1.0)


def test_usable_roll():
    assert usable_roll(None) == 0
    assert usable_roll(45) == 0
    assert usable_roll(-45) == 0
    assert usable_roll(float("nan")) == 0
    assert usable_roll(float("inf")) == 0
    assert usable_roll(-3) == -3
    assert usable_roll(30) == 30


def test_vertical_blade_seen_head_on_root_to_tip():
    axes = photo_axes(_along(6, 3.0), root_to_tip=True)
    assert [a.axis_image_deg for a in axes] == pytest.approx([0.0] * 6, abs=1e-6)
    assert [a.axis_view_deg for a in axes] == pytest.approx([90.0] * 6, abs=1e-6)
    assert [a.s_m for a in axes] == pytest.approx([3.0 * i for i in range(6)], abs=1e-6)
    assert [a.depth_residual_m for a in axes] == pytest.approx([0.0] * 6, abs=1e-6)
    assert [a.side_residual_m for a in axes] == pytest.approx([0.0] * 6, abs=1e-6)


def test_vertical_blade_tip_to_root_still_points_up():
    shots = [shot(i, 20.0, -100.0, 80.0 - 3.0 * i, 0, 0) for i in range(6)]      # el dron baja
    axes = photo_axes(shots, root_to_tip=False)
    assert [a.axis_image_deg for a in axes] == pytest.approx([0.0] * 6, abs=1e-6)
    assert [a.s_m for a in axes] == pytest.approx([-3.0 * i for i in range(6)], abs=1e-6)


def test_blade_tilted_30_degrees_towards_the_right_of_the_image():
    t = math.radians(30)
    axes = photo_axes(_along(6, 3.0, east=math.sin(t), up=math.cos(t)), root_to_tip=True)
    assert [a.axis_image_deg for a in axes] == pytest.approx([30.0] * 6, abs=0.01)
    assert [a.axis_view_deg for a in axes] == pytest.approx([90.0] * 6, abs=0.01)


def test_blade_whose_tip_goes_away_from_the_camera():
    t = math.radians(20)
    axes = photo_axes(_along(6, 3.0, north=math.sin(t), up=math.cos(t)), root_to_tip=True)
    assert [a.axis_view_deg for a in axes] == pytest.approx([70.0] * 6, abs=0.01)
    assert [a.axis_image_deg for a in axes] == pytest.approx([0.0] * 6, abs=0.01)


def test_roll_turns_the_blade_in_the_photo():
    axes = photo_axes(_along(6, 3.0, roll=5.0), root_to_tip=True)
    assert [a.axis_image_deg for a in axes] == pytest.approx([-5.0] * 6, abs=1e-6)
    assert [a.axis_view_deg for a in axes] == pytest.approx([90.0] * 6, abs=1e-6)
    unusable = photo_axes(_along(6, 3.0, roll=45.0), root_to_tip=True)
    assert [a.axis_image_deg for a in unusable] == pytest.approx([0.0] * 6, abs=1e-6)


def test_photo_layout_turns_each_photo_by_its_usable_roll():
    shots = _along(5, 3.0)
    shots[1].roll_deg, shots[2].roll_deg, shots[3].roll_deg = 4.0, 45.0, float("nan")
    layout = photo_layout(shots, 1000.0, root_to_tip=True)
    assert layout.photo_angles == pytest.approx([0.0, -4.0, 0.0, 0.0, 0.0], abs=1e-6)
    assert layout.angle_deg == pytest.approx(0.0, abs=1e-6)                   # la referencia no tiene alabeo
    assert layout.offsets == pytest.approx(photo_layout(_along(5, 3.0), 1000.0, True).offsets)


def test_photo_axes_without_geometry():
    with pytest.raises(NoGeometry):
        photo_axes([shot(i, 20.0, -100.0, 50.0, 0, 0) for i in range(3)], True)
    with pytest.raises(NoGeometry):
        photo_axes([shot(i, 20.0, -100.0, 50.0 + 3 * i, None, 0) for i in range(3)], True)
    with pytest.raises(NoGeometry):                     # la pala va hacia la cámara en todas las fotos
        photo_axes(_along(4, 3.0, north=1.0, up=0.0), True)


def test_one_photo_looking_along_the_blade_does_not_lose_the_face():
    shots = _along(6, 3.0)
    # mira hacia arriba, a lo largo de la pala vertical, desde 10 m más abajo y junto a ella: su
    # punto mirado cae en la recta
    shots[2].pitch_deg = 90.0
    shots[2].lat += 10.0 / M_PER_DEG_LAT
    shots[2].alt_m -= 10.0
    axes = photo_axes(shots, root_to_tip=True)
    assert axes[2].axis_image_deg is None and axes[2].axis_view_deg is None
    assert axes[2].s_m == pytest.approx(6.0, abs=1e-6)
    assert axes[2].depth_residual_m == 0.0 and axes[2].side_residual_m == pytest.approx(0.0, abs=1e-6)
    others = [a for i, a in enumerate(axes) if i != 2]
    assert [a.axis_image_deg for a in others] == pytest.approx([0.0] * 5, abs=1e-6)
    assert [a.axis_view_deg for a in others] == pytest.approx([90.0] * 5, abs=1e-6)


def test_axis_direction_comes_from_the_kept_points_not_the_last_one():
    line = np.array([[0.0, 0.0, z] for z in range(16)])          # 0 → 15 m hacia arriba
    jumped = np.vstack([line, [[0.0, 0.0, -2.0]]])               # la última foto vuelve a −2 m
    assert blade_axis(line, True) == pytest.approx([0.0, 0.0, 1.0], abs=1e-9)
    assert blade_axis(jumped, True) == pytest.approx([0.0, 0.0, 1.0], abs=1e-9)
    assert blade_axis(jumped, False) == pytest.approx([0.0, 0.0, -1.0], abs=1e-9)


def _angle_deg(u, v):
    return math.degrees(math.acos(min(1.0, abs(float(u @ v)))))


@pytest.mark.parametrize("kind", ["side", "depth"])
def test_one_photo_off_the_line_barely_moves_the_axis(kind):
    clean = _along(23, 3.0)
    shots = _along(24, 3.0)
    last = shots[-1]
    if kind == "side":
        last.lon += 5.0 / M_PER_DEG_LON          # el dron, y su punto mirado, 5 m al este
    else:
        last.distance_m += 5.0                   # el punto mirado 5 m más allá
    ref = blade_axis(look_points(clean), True)
    looks = look_points(shots)
    assert _angle_deg(blade_axis(looks, True), ref) < 0.5
    plain = np.linalg.svd(looks - looks.mean(axis=0), full_matrices=False)[2][0]
    assert _angle_deg(plain, ref) > 0.5             # sin descartar, esa foto sí lo inclinaría
    out = photo_axes(shots, True)[-1]
    if kind == "side":
        assert out.side_residual_m == pytest.approx(5.0, abs=0.05)
        assert out.depth_residual_m == pytest.approx(0.0, abs=0.05)
    else:
        assert out.depth_residual_m == pytest.approx(5.0, abs=0.05)
        assert out.side_residual_m == pytest.approx(0.0, abs=0.05)



# --- revisión final: el eje se ajusta solo con las fotos de la tira (M1) ----------------------

def test_the_axis_is_fitted_only_with_the_photos_in_the_strip():
    shots = _along(24, 80.0 / 23)                    # 24 fotos a lo largo de 80 m de pala vertical
    shots[5].lon += 150.0 / M_PER_DEG_LON            # una foto 150 m al este (excluida de la tira)
    fit = [i != 5 for i in range(24)]
    axes = photo_axes(shots, True, fit_mask=fit)
    others = [a for i, a in enumerate(axes) if i != 5]
    assert [a.axis_image_deg for a in others] == pytest.approx([0.0] * 23, abs=1.0)
    s = [a.s_m for a in others]
    assert max(s) - min(s) == pytest.approx(80.0, abs=0.5)
    # la foto excluida también lleva sus valores, medidos contra ese eje
    assert axes[5].axis_image_deg == pytest.approx(0.0, abs=1.0)
    assert axes[5].side_residual_m == pytest.approx(150.0, abs=0.5)
    assert axes[5].s_m == pytest.approx(5 * 80.0 / 23, abs=0.5)
    # sin máscara, todas cuentan (comportamiento de siempre): esa foto inclina el eje
    plain = photo_axes(shots, True)
    assert abs(plain[0].axis_image_deg) > 45
    assert [(a.axis_image_deg, a.s_m) for a in photo_axes(shots, True, fit_mask=[True] * 24)] == \
        [(a.axis_image_deg, a.s_m) for a in plain]


def test_the_fit_mask_needs_two_photos():
    shots = _along(6, 3.0)
    with pytest.raises(NoGeometry):
        photo_axes(shots, True, fit_mask=[True, False, False, False, False, False])
