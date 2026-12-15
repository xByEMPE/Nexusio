import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from nexus_desktop.singlestop.excel_source import SourceError
from nexus_desktop.singlestop.model import DIST_MEASURED, DIST_PLANNED
from nexus_desktop.singlestop.nexus_source import (
    PlannedShot, check_assignment, is_result_json, match_files, read_flights, time_offset_s)

T0 = datetime(2026, 12, 15, 10, 15, 0, tzinfo=timezone.utc)
LAT0, LON0 = 40.0, -3.0


def _image(seq, face, blade="A", *, capture=True, flight=1, sensor=None, null_capture=False):
    img = {
        "status": "captured" if capture else "missing", "seq": seq, "imageName": f"F-{seq}",
        "componentIndex": blade, "componentView": face, "distanceToRoot": 10.0 + seq,
        "distanceToComponent": 5.0,
        "planned": {"lat": LAT0, "lon": LON0, "alt": 50.0, "gimbalPitch": -10.0, "yaw": 90.0},
    }
    if capture:
        t = (T0 + timedelta(seconds=seq)).strftime("%Y-%m-%dT%H:%M:%SZ")
        if null_capture:
            img["capture"] = {"time": t, "fileNo": None, "expectedFileName": None, "yaw": None,
                              "gimbalPitch": None, "sensorDistance": None, "modelClearance": None}
        else:
            img["capture"] = {"time": t, "fileNo": seq, "expectedFileName": f"DJI_20261215101500_{seq:04d}",
                              "lat": LAT0 + 1e-6, "lon": LON0, "alt": 51.0, "yaw": 91.0, "gimbalPitch": -11.0,
                              "sensorDistance": sensor, "modelClearance": 4.5}
    return img


def flight_json(flight, folder, faces, first_seq, previous=(), turbine="T01", extra=0, **kw):
    """faces: lista de (pala, cara, n_fotos) o (pala, cara, [seq...])."""
    images, seq = [], first_seq
    for blade, face, n in faces:
        seqs = n if isinstance(n, list) else list(range(seq, seq + n))
        for s in seqs:
            images.append(_image(s, face, blade, **kw))
        seq = max(seqs) + 1
    images += [{"status": "extra", "capture": {"time": "2026-12-15T10:20:00Z"}} for _ in range(extra)]
    return {"turbine": turbine, "bladeLength": 82.0, "flight": flight, "firstSeq": first_seq,
            "totalPlannedPhotos": len(images), "previousFlights": list(previous), "folder": folder,
            "missionId": f"M{flight}", "images": images}


def write(tmp_path, name, data):
    p = tmp_path / name
    p.write_text(json.dumps(data), encoding="utf-8")
    return p


def test_is_result_json(tmp_path):
    assert is_result_json(write(tmp_path, "a.json", flight_json(1, "F", [("A", "LE", 1)], 1)))
    assert not is_result_json(write(tmp_path, "b.json", {"turbine": "T"}))
    bad = tmp_path / "c.json"
    bad.write_text("no es json")
    assert not is_result_json(bad)


def test_reads_one_flight(tmp_path):
    j = write(tmp_path, "1.json", flight_json(1, "F1", [("A", "LE", 3), ("B", "SS", 3)], 1, sensor=3.2))
    f = read_flights([j])
    assert f.turbine == "T01" and f.blade_length_m == 82.0
    assert len(f.kept) == 6 and f.superseded == []
    s = [x for x in f.kept if x.blade == "A" and x.face == "LE"][0]
    assert (s.seq, s.flight, s.card_folder, s.root_m, s.yaw_deg) == (1, 1, "F1", 11.0, 91.0)
    assert s.distance_m == 3.2
    assert {x.blade for x in f.kept} == {"A", "B"}


def test_capture_wins_over_planned_and_sensor_distance_is_measured(tmp_path):
    f = read_flights([write(tmp_path, "1.json", flight_json(1, "F", [("A", "LE", 1)], 1, sensor=3.2))])
    s = f.kept[0]
    assert s.lat == pytest.approx(LAT0 + 1e-6) and s.alt_m == 51.0 and s.pitch_deg == -11.0
    assert s.planned_lat == LAT0 and s.planned_alt_m == 50.0
    assert (s.distance_m, s.distance_kind) == (3.2, DIST_MEASURED)
    assert s.expected_name == "DJI_20261215101500_0001" and s.file_no == 1
    assert s.time_utc == T0 + timedelta(seconds=1)


def test_falls_back_to_planned_when_capture_values_are_null(tmp_path):
    f = read_flights([write(tmp_path, "1.json", flight_json(1, "F", [("A", "LE", 1)], 1, null_capture=True))])
    s = f.kept[0]
    assert (s.lat, s.lon, s.alt_m) == (LAT0, LON0, 50.0)
    assert (s.yaw_deg, s.pitch_deg) == (90.0, -10.0)
    assert (s.distance_m, s.distance_kind) == (5.0, DIST_PLANNED)
    assert s.expected_name is None and s.file_no is None


def test_resumed_face_keeps_the_latest_flight(tmp_path):
    j1 = write(tmp_path, "1.json", flight_json(1, "F1", [("A", "LE", 3), ("A", "SS", [4, 5])], 1))
    j2 = write(tmp_path, "2.json", flight_json(2, "F2", [("A", "SS", [4, 5, 6]), ("A", "TE", 3)], 4, previous=[1]))
    f = read_flights([j1, j2])
    assert sorted((s.face, s.flight) for s in f.kept) == [("LE", 1)] * 3 + [("SS", 2)] * 3 + [("TE", 2)] * 3
    assert [(s.face, s.seq, s.flight) for s in f.superseded] == [("SS", 4, 1), ("SS", 5, 1)]


def test_different_turbines_are_rejected(tmp_path):
    j1 = write(tmp_path, "uno.json", flight_json(1, "F1", [("A", "LE", 1)], 1, turbine="T01"))
    j2 = write(tmp_path, "dos.json", flight_json(2, "F2", [("A", "TE", 1)], 2, turbine="T02"))
    with pytest.raises(SourceError) as e:
        read_flights([j1, j2])
    msg = str(e.value)
    assert "uno.json" in msg and "dos.json" in msg and "T01" in msg and "T02" in msg


def test_duplicate_flight_number_is_rejected(tmp_path):
    j1 = write(tmp_path, "uno.json", flight_json(1, "F1", [("A", "LE", 1)], 1))
    j2 = write(tmp_path, "dos.json", flight_json(1, "F2", [("A", "TE", 1)], 2))
    with pytest.raises(SourceError) as e:
        read_flights([j1, j2])
    assert "uno.json" in str(e.value) and "dos.json" in str(e.value)


def test_extra_entries_are_counted_in_a_warning(tmp_path):
    f = read_flights([write(tmp_path, "1.json", flight_json(1, "F", [("A", "LE", 2)], 1, extra=3))])
    assert len(f.kept) == 2
    assert any("3" in w and "extra" in w.lower() for w in f.warnings)


def _card(tmp_path, name, files):
    d = tmp_path / name
    d.mkdir()
    for n in files:
        (d / n).write_bytes(b"x")
    return d


def test_matches_by_expected_name_prefix(tmp_path):
    f = read_flights([write(tmp_path, "1.json", flight_json(1, "F1", [("A", "LE", 3)], 1))])
    card = _card(tmp_path, "100_F1", [f"DJI_20261215101500_{i:04d}_V.JPG" for i in (1, 2, 3)])
    kept, sup, unmentioned, warns = match_files(f, [card])
    assert kept[3].name == "DJI_20261215101500_0003_V.JPG"
    assert len(kept) == 3 and sup == {} and unmentioned == [] and warns == []


def test_matches_by_file_number_when_name_is_missing(tmp_path):
    data = flight_json(1, "F1", [("A", "LE", 2)], 1)
    for img in data["images"]:
        img["capture"]["expectedFileName"] = None
    f = read_flights([write(tmp_path, "1.json", data)])
    card = _card(tmp_path, "F1", ["DJI_20261215101500_0001_W.JPG", "DJI_20261215101501_0002_V.JPG"])
    kept, _, unmentioned, warns = match_files(f, [card])
    assert kept[1].name.endswith("0001_W.JPG") and kept[2].name.endswith("0002_V.JPG")
    assert unmentioned == [] and warns == []


def test_missing_file_and_unmentioned_file_are_reported(tmp_path):
    f = read_flights([write(tmp_path, "1.json", flight_json(1, "F1", [("A", "LE", 3)], 1))])
    card = _card(tmp_path, "F1", ["DJI_20261215101500_0001_V.JPG", "DJI_20261215101500_0002_V.JPG",
                                  "DJI_20261215101500_0099_V.JPG"])
    kept, _, unmentioned, warns = match_files(f, [card])
    assert sorted(kept) == [1, 2]
    assert [p.name for p in unmentioned] == ["DJI_20261215101500_0099_V.JPG"]
    assert any("3" in w and "A" in w and "LE" in w for w in warns)


def test_superseded_files_are_matched_with_seq_times_1000_plus_flight(tmp_path):
    j1 = write(tmp_path, "1.json", flight_json(1, "F1", [("A", "SS", [4, 5])], 4))
    j2 = write(tmp_path, "2.json", flight_json(2, "F2", [("A", "SS", [4, 5])], 4, previous=[1]))
    f = read_flights([j1, j2])
    c1 = _card(tmp_path, "F1", ["DJI_20261215101500_0004_V.JPG", "DJI_20261215101500_0005_V.JPG"])
    c2 = _card(tmp_path, "F2", ["DJI_20261215101500_0004_V.JPG", "DJI_20261215101500_0005_V.JPG"])
    kept, sup, unmentioned, warns = match_files(f, [c1, c2])
    assert sorted(kept) == [4, 5] and all(p.parent == c2 for p in kept.values())
    assert sorted(sup) == [4001, 5001] and all(p.parent == c1 for p in sup.values())
    assert unmentioned == [] and warns == []


def test_time_offset_is_rounded_to_quarter_hours():
    base = datetime(2026, 12, 15, 10, 0, 0)
    pairs = [(base + timedelta(seconds=s), base) for s in (21601, 21598, 21600)]
    assert time_offset_s(pairs) == 21600


def _shot(dlat_m=0.0):
    return PlannedShot(
        seq=1, flight=1, card_folder="F", blade="A", face="LE", root_m=1.0, status="captured",
        expected_name=None, file_no=None, time_utc=T0,
        lat=LAT0 + dlat_m / 6371000.0 * 57.29577951308232, lon=LON0, alt_m=50.0,
        yaw_deg=0.0, pitch_deg=0.0, distance_m=3.0, distance_kind=DIST_PLANNED,
        planned_lat=LAT0, planned_lon=LON0, planned_alt_m=50.0)


def test_check_assignment_flags_time_and_position():
    t = T0
    at_planned, m29, m31 = _shot(0.0), _shot(2.9), _shot(3.1)
    assert check_assignment(at_planned, t + timedelta(seconds=4), 0) is None
    assert "hora" in check_assignment(at_planned, t + timedelta(seconds=6), 0)
    assert check_assignment(m29, t, 0) is None
    assert "posición" in check_assignment(m31, t, 0)
    # con desfase de zona horaria
    assert check_assignment(at_planned, t + timedelta(seconds=21600 + 2), 21600) is None


def test_check_assignment_skips_missing_data():
    s = _shot(50.0)
    s2 = PlannedShot(**{**s.__dict__, "lat": None, "lon": None, "time_utc": None})
    assert check_assignment(s2, T0 + timedelta(hours=3), 0) is None


def test_card_folder_prefers_exact_then_suffix_then_substring(tmp_path):
    ja = write(tmp_path, "1.json", flight_json(1, "T01-1", [("A", "LE", 1)], 1))
    f = read_flights([ja])
    c10 = _card(tmp_path, "DJI_T01-10", ["DJI_20261215101500_0001_V.JPG"])
    c1 = _card(tmp_path, "DJI_T01-1", [])
    kept, _, _, warns = match_files(f, [c10, c1])
    assert kept == {} and any("1" in w for w in warns)  # la carpeta T01-1 está vacía: no se toma la T01-10
    exact = _card(tmp_path, "T01-1", ["DJI_20261215101500_0001_V.JPG"])
    kept, _, _, _ = match_files(f, [c10, exact])
    assert kept[1].parent == exact


def test_name_prefix_must_end_at_stem_end_or_underscore(tmp_path):
    f = read_flights([write(tmp_path, "1.json", flight_json(1, "F1", [("A", "LE", 1)], 1))])
    card = _card(tmp_path, "F1", ["DJI_20261215101500_00010_V.JPG"])
    kept, _, unmentioned, warns = match_files(f, [card])
    assert kept == {} and len(unmentioned) == 1 and warns


def test_lens_variants_pick_first_and_warn(tmp_path):
    f = read_flights([write(tmp_path, "1.json", flight_json(1, "F1", [("A", "LE", 1)], 1))])
    card = _card(tmp_path, "F1", ["DJI_20261215101500_0001_W.JPG", "DJI_20261215101500_0001_V.JPG",
                                  "DJI_20261215101500_0001_T.JPG"])
    kept, _, unmentioned, warns = match_files(f, [card])
    assert kept[1].name == "DJI_20261215101500_0001_T.JPG"
    assert unmentioned == []
    assert any("0001_T.JPG" in w and "2" in w for w in warns)


@pytest.mark.parametrize("field", ["flight", "seq", "fileNo"])
def test_non_numeric_values_raise_source_error_naming_file(tmp_path, field):
    d = flight_json(1, "F", [("A", "LE", 1)], 1)
    if field == "flight":
        d["flight"] = "uno"
    elif field == "seq":
        d["images"][0]["seq"] = "x"
    else:
        d["images"][0]["capture"]["fileNo"] = "abc"
    with pytest.raises(SourceError) as e:
        read_flights([write(tmp_path, "malo.json", d)])
    assert "malo.json" in str(e.value)


def test_non_blade_entries_are_ignored_with_one_warning(tmp_path):
    d = flight_json(1, "F", [("A", "LE", 2)], 1)
    d["images"].append(_image(10, "LE", "X"))
    d["images"].append(_image(11, "ZZ", "A"))
    f = read_flights([write(tmp_path, "1.json", d)])
    assert len(f.kept) == 2
    assert [w for w in f.warnings if "2 entradas que no son de pala se ignoraron" in w]


def test_missing_planned_block_leaves_planned_position_unknown(tmp_path):
    d = flight_json(1, "F", [("A", "LE", 1)], 1)
    del d["images"][0]["planned"]
    s = read_flights([write(tmp_path, "1.json", d)]).kept[0]
    assert (s.planned_lat, s.planned_lon, s.planned_alt_m) == (None, None, None)
    assert check_assignment(s, T0 + timedelta(seconds=1), 0) is None


def test_turbine_comparison_ignores_case_and_spaces(tmp_path):
    j1 = write(tmp_path, "1.json", flight_json(1, "F1", [("A", "LE", 1)], 1, turbine=" T01 "))
    j2 = write(tmp_path, "2.json", flight_json(2, "F2", [("A", "TE", 1)], 2, turbine="t01"))
    assert read_flights([j1, j2]).turbine == "T01"


def test_planned_photos_never_captured_are_warned_per_face(tmp_path):
    data = flight_json(1, "F1", [("A", "LE", 4), ("B", "SS", 2)], 1)
    for img in data["images"]:
        if img["seq"] in (3, 4):
            img["status"] = "missing"
            img.pop("capture")
    f = read_flights([write(tmp_path, "1.json", data)])
    assert f.warnings == ["Pala A, cara LE: 2 fotos planificadas sin captura (posiciones 3, 4)."]


def test_one_missing_photo_uses_singular_and_complete_faces_do_not_warn(tmp_path):
    data = flight_json(1, "F1", [("A", "LE", 3)], 1)
    data["images"][1]["status"] = "missing"
    data["images"][1].pop("capture")
    f = read_flights([write(tmp_path, "1.json", data)])
    assert f.warnings == ["Pala A, cara LE: 1 foto planificada sin captura (posición 2)."]
    ok = read_flights([write(tmp_path, "2.json", flight_json(1, "F1", [("A", "LE", 3)], 1))])
    assert ok.warnings == []


def test_file_number_fallback_never_takes_the_id_photo(tmp_path):
    data = flight_json(1, "F1", [("A", "LE", 2)], 1)
    for img in data["images"]:
        img["capture"]["expectedFileName"] = "NO_EXISTE_%d" % img["seq"]
    data["idPhoto"] = {"expectedFileName": "DJI_20261215099999_0002"}
    f = read_flights([write(tmp_path, "1.json", data)])
    card = _card(tmp_path, "F1", ["DJI_20261215100000_0001_ID.JPG", "DJI_20261215100000_0001_V_ID.JPG",
                                  "DJI_20261215100000_0001_ID_V.JPG", "DJI_20261215099999_0002_V.JPG",
                                  "DJI_20261215101501_0002_W.JPG"])
    kept, _, _, warns = match_files(f, [card])
    assert 1 not in kept
    assert kept[2].name == "DJI_20261215101501_0002_W.JPG"
    assert any("posición 1" in w for w in warns)
