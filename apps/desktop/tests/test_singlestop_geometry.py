"""Pruebas de la geometría Single Stop."""
import math
from pathlib import Path

import numpy as np
import pytest

from nexus_desktop.singlestop.geometry import (
    NoGeometry, axis_angle_deg, blade_angle_deg, blade_axis, camera_axes, enu, fit_calibration, image_offsets,
    look_points,
    photo_layout, root_distances_from_path, rotate_offsets, shot_gsd_mm_px, turning_photos,
)
from nexus_desktop.singlestop.model import Shot


def shot(i, lat, lon, alt, yaw, pitch, dist=10.0, root=None):
    return Shot(path=Path(f"{i}.jpg"), blade="A", face="LE", order=i, lat=lat, lon=lon, alt_m=alt,
                yaw_deg=yaw, pitch_deg=pitch, distance_m=dist, distance_kind="measured", root_m=root)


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
