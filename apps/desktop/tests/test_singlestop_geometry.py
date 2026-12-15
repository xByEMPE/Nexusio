"""Pruebas de la geometría Single Stop."""
from pathlib import Path

import pytest

from nexus_desktop.singlestop.geometry import (
    NoGeometry, blade_angle_deg, camera_axes, fit_calibration, image_offsets,
    root_distances_from_path, rotate_offsets, shot_gsd_mm_px,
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
