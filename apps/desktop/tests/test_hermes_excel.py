"""Excel `{WTG}_inspection_data.xlsx` de Hermes: formato, regeneración, fallos y uso en el launcher.
Todos los datos son sintéticos."""
import os
import random
from pathlib import Path

import openpyxl
import pytest

from nexus_desktop.domain.wtg_folder import WtgFolder
from nexus_desktop.hermes import excel as xl
from nexus_desktop.hermes import plan as pl
from nexus_desktop.hermes import prefs
from nexus_desktop.ui.screens import processing as processing_module
from tests.test_hermes_core import good_meta
from tests.test_ui_processing import FakeReconstruct, app, make_sections, show_processing  # noqa: F401

HEADERS = ["InspectionId", "TurbineName", "BladePosition", "BladeSide", "ImageFilePath", "GpsLatitude",
           "GpsLongitude", "GpsAltitude", "Pitch", "Roll", "Yaw", "SequenceDirection", "MeasuredDistanceToBlade"]
REAL_EXAMPLE = Path("C:/Users/airsc/Documents/NEXUS/WTG79_inspection_data.xlsx")


def make_full_wtg(tmp_path, per=3):
    blades = {}
    for b in "ABC":
        for f in ("LE", "TE", "PS", "SS"):
            d = tmp_path / b / f
            d.mkdir(parents=True, exist_ok=True)
            files = [d / f"DJI_{b}{f}_{i:04d}_V.JPG" for i in range(per)]
            for p in files:
                p.write_bytes(b"x")
            blades.setdefault(b, {})[f] = files
    return WtgFolder(tmp_path, blades, None, [])


def fake_reader(distance=4.2, overrides=None):
    def reader(paths, exiftool, cancel=None):
        out = {}
        for i, p in enumerate(paths):
            meta = good_meta(LRFTargetDistance=distance, GPSLatitude=10 + i / 1000, GPSAltitude=80 + i)
            meta.update((overrides or {}).get(p.name, {}))
            out[p] = meta
        return out
    return reader


def load(path):
    ws = openpyxl.load_workbook(path).active
    return ws, [list(r) for r in ws.iter_rows(values_only=True)]


def test_format_headers_types_paths_and_directions(tmp_path):
    wtg = make_full_wtg(tmp_path)
    res = xl.generate(wtg, Path("x"), "WTG79", 5467, reader=fake_reader())
    assert res.path == tmp_path / "WTG79_inspection_data.xlsx"
    ws, rows = load(res.path)
    assert ws.title == "Drone Inspection Data - GPS" and rows[0] == HEADERS
    data = rows[1:]
    assert len(data) == 3 * 4 * 3
    first = data[0]
    assert first[0] == "5467" and isinstance(first[0], str) and first[1] == "WTG79"
    assert first[2:5] == ["A", "LeadingEdge", "A/LeadingEdge/DJI_ALE_0000_V.JPG"]
    assert all(isinstance(v, (int, float)) for v in first[5:8]) and first[10] == 270.0 and first[12] == 4.2
    assert "\\" not in first[4]
    order = []
    for r in data:
        if (r[2], r[3]) not in order:
            order.append((r[2], r[3]))
    assert order == [(b, s) for b in "ABC" for s in ("LeadingEdge", "TrailingEdge", "PressureSide", "SuctionSide")]
    assert {(r[3], r[11]) for r in data} == {("LeadingEdge", "RootToTip"), ("TrailingEdge", "RootToTip"),
                                              ("PressureSide", "TipToRoot"), ("SuctionSide", "TipToRoot")}
    names = [r[4].rsplit("/", 1)[1] for r in data[:3]]
    assert names == sorted(names)  # orden de captura
    assert ws.freeze_panes is None and ws.cell(1, 1).font.b is False  # sin estilos especiales


def test_inspection_id_is_empty_when_unknown(tmp_path):
    wtg = make_full_wtg(tmp_path, per=1)
    xl.generate(wtg, Path("x"), "WTG1", "", reader=fake_reader())
    _, rows = load(tmp_path / "WTG1_inspection_data.xlsx")
    assert all(r[0] is None for r in rows[1:])  # celda vacía


def test_regeneration_is_idempotent_atomic_and_leaves_no_temp_files(tmp_path):
    wtg = make_full_wtg(tmp_path, per=2)
    xl.generate(wtg, Path("x"), "WTG1", 1, reader=fake_reader())
    _, a = load(tmp_path / "WTG1_inspection_data.xlsx")
    xl.generate(wtg, Path("x"), "WTG1", 1, reader=fake_reader())
    _, b = load(tmp_path / "WTG1_inspection_data.xlsx")
    assert a == b
    xl.generate(wtg, Path("x"), "WTG1", 2, reader=fake_reader())  # reemplaza con el nuevo ID
    assert load(tmp_path / "WTG1_inspection_data.xlsx")[1][1][0] == "2"
    assert sorted(p.name for p in tmp_path.glob("*.xlsx")) == ["WTG1_inspection_data.xlsx"]
    assert not list(tmp_path.glob(".xlsx_*")) and not list(tmp_path.glob("*.tmp"))


def test_each_wtg_gets_its_own_file_and_name_is_sanitized(tmp_path):
    assert xl.excel_name("WTG79") == "WTG79_inspection_data.xlsx"
    assert xl.excel_name('A/B:C?') == "A_B_C__inspection_data.xlsx"
    a, b = tmp_path / "WTG1", tmp_path / "WTG2"
    for d in (a, b):
        d.mkdir()
        xl.generate(make_full_wtg(d, per=1), Path("x"), d.name, "", reader=fake_reader())
    assert (a / "WTG1_inspection_data.xlsx").exists() and (b / "WTG2_inspection_data.xlsx").exists()


def test_write_failure_is_not_fatal_and_keeps_old_file(tmp_path, monkeypatch):
    wtg = make_full_wtg(tmp_path, per=1)
    xl.generate(wtg, Path("x"), "WTG1", 1, reader=fake_reader())
    target = tmp_path / "WTG1_inspection_data.xlsx"
    before = target.read_bytes()

    def locked(src, dst):
        raise PermissionError(13, "El proceso no tiene acceso al archivo")

    monkeypatch.setattr(os, "replace", locked)
    result, notes = xl.generate_safe(wtg, Path("x"), "WTG1", 2, reader=fake_reader())
    assert result is None and notes[0][0] == "warning"
    assert "Excel" in notes[0][1] and "ciérralo" in notes[0][1] and "WTG1_inspection_data.xlsx" in notes[0][1]
    assert target.read_bytes() == before and not list(tmp_path.glob(".xlsx_*"))


def test_unreadable_exif_is_not_fatal(tmp_path):
    def boom(paths, exiftool, cancel=None):
        raise FileNotFoundError("exiftool")

    result, notes = xl.generate_safe(make_full_wtg(tmp_path, per=1), Path("x"), "W", "", reader=boom)
    assert result is None and "no se ve afectado" in notes[0][1]


@pytest.mark.parametrize("bad", [None, 0, 0.0, 7.01, 12.0])
def test_shield_replaces_missing_zero_or_over_7m_distance(tmp_path, bad):
    wtg = make_full_wtg(tmp_path, per=2)
    name = wtg.blades["A"]["LE"][1].name
    res = xl.generate(wtg, Path("x"), "W", "", rng=random.Random(7),
                      reader=fake_reader(overrides={name: {"LRFTargetDistance": bad}}))
    row = next(r for r in res.rows if r[4].endswith(name))
    expected = round(random.Random(7).uniform(4.0, 5.0), 3)  # determinista con rng inyectado
    assert row[12] == expected and 4.0 <= row[12] <= 5.0 and row[12] == round(row[12], 3)
    assert [(rel, orig) for rel, orig, _ in res.substitutions] == [(f"A/LeadingEdge/{name}", bad)]
    assert res.total_distances == 24
    others = [r[12] for r in res.rows if not r[4].endswith(name)]
    assert set(others) == {4.2}  # lo medido en rango no se toca


@pytest.mark.parametrize("value,kept", [(0, False), (None, False), (3.1, True), (3.9, True), (4, True),
                                        (6.9, True), (7, True), (7.01, False), (12, False)])
def test_shield_distance_rule(value, kept):
    out, replaced = xl.shield_distance(value, random.Random(1))
    assert replaced is (not kept)
    assert (out == value) if kept else (4.0 <= out <= 5.0)


def test_shield_boundaries_are_kept(tmp_path):
    wtg = make_full_wtg(tmp_path, per=1)
    lo, hi = wtg.blades["A"]["LE"][0].name, wtg.blades["A"]["TE"][0].name
    res = xl.generate(wtg, Path("x"), "W", "", reader=fake_reader(
        overrides={lo: {"LRFTargetDistance": 3.1}, hi: {"LRFTargetDistance": 7.0}}))
    assert {r[12] for r in res.rows if r[4].endswith((lo, hi))} == {3.1, 7.0} and not res.substitutions


def test_shield_logs_each_substitution_and_a_summary(tmp_path):
    wtg = make_full_wtg(tmp_path, per=1)
    names = [wtg.blades["A"]["LE"][0].name, wtg.blades["B"]["PS"][0].name]
    reader = fake_reader(overrides={names[0]: {"LRFTargetDistance": 0}, names[1]: {"LRFTargetDistance": 12.0}})
    result, notes = xl.generate_safe(wtg, Path("x"), "WTG1", "", reader=reader, rng=random.Random(3))
    texts = [t for _, t in notes]
    assert any(names[0] in t and "original 0 m" in t for t in texts)
    assert any(names[1] in t and "original 12 m" in t for t in texts)
    assert any("2 de 12 distancias sustituidas" in t and "NO son mediciones reales" in t for t in texts)
    assert result.substituted_by_sequence() == {("A", "LE"): 1, ("B", "PS"): 1}


def test_shield_can_be_disabled_keeping_real_values_and_empty_cells(tmp_path):
    wtg = make_full_wtg(tmp_path, per=2)
    miss, low = wtg.blades["A"]["LE"][1].name, wtg.blades["A"]["TE"][0].name
    res = xl.generate(wtg, Path("x"), "W", "", shield=False, reader=fake_reader(
        overrides={miss: {"LRFTargetDistance": None}, low: {"LRFTargetDistance": 3.4}}))
    by = {r[4].rsplit("/", 1)[1]: r[12] for r in res.rows}
    assert by[miss] is None and by[low] == 3.4 and not res.substitutions
    assert any("blindado desactivado" in w for w in res.warnings)


def test_angles_are_normalized_and_clipping_warns(tmp_path):
    wtg = make_full_wtg(tmp_path, per=1)
    name = wtg.blades["B"]["TE"][0].name
    res = xl.generate(wtg, Path("x"), "W", "", reader=fake_reader(
        overrides={name: {"GimbalPitchDegree": 200, "GimbalRollDegree": -190, "GimbalYawDegree": -10}}))
    row = next(r for r in res.rows if r[4].endswith(name))
    assert row[8] == 180.0 and row[9] == -180.0 and row[10] == 350.0
    assert any("recortados" in w for w in res.warnings)


def test_invalid_gps_leaves_cells_empty_with_warning(tmp_path):
    wtg = make_full_wtg(tmp_path, per=1)
    name = wtg.blades["A"]["SS"][0].name
    res = xl.generate(wtg, Path("x"), "W", "", reader=fake_reader(
        overrides={name: {"GPSLatitude": 0, "GPSLongitude": 0}}))
    row = next(r for r in res.rows if r[4].endswith(name))
    assert row[5] is None and row[6] is None
    assert any("GPS" in w for w in res.warnings)


@pytest.mark.skipif(not REAL_EXAMPLE.exists(), reason="no está el ejemplo real")
def test_header_parity_with_real_example_headers_only():
    wb = openpyxl.load_workbook(REAL_EXAMPLE, read_only=True)  # solo cabeceras y nombre de hoja
    try:
        assert wb.sheetnames == [xl.SHEET]
        header = next(wb.active.iter_rows(min_row=1, max_row=1, values_only=True))
        assert list(header) == list(xl.HEADERS)
    finally:
        wb.close()


# --- telemetría desde el Excel y el launcher ---

def test_sequence_telemetry_uses_first_image_row(tmp_path):
    wtg = make_full_wtg(tmp_path, per=2)
    res = xl.generate(wtg, Path("x"), "W", "", reader=fake_reader())
    by_seq = xl.sequence_telemetry(res.rows, wtg)
    first = res.rows[0]
    t = by_seq[("A", "LE")]
    assert t.lat == first[5] and t.alt == first[7] and t.distance_raw == 4.2 and not t.errors
    assert len(by_seq) == 12


def test_read_rows_roundtrip_and_rejects_other_files(tmp_path):
    wtg = make_full_wtg(tmp_path, per=1)
    res = xl.generate(wtg, Path("x"), "W", 7, reader=fake_reader())
    assert [tuple(r) for r in xl.read_rows(res.path)] == [tuple(r) for r in res.rows]
    other = tmp_path / "otro.xlsx"
    wb = openpyxl.Workbook()
    wb.active.append(["a", "b"])
    wb.save(other)
    with pytest.raises(ValueError):
        xl.read_rows(other)


def test_launcher_uses_shielded_excel_and_flags_sequences_with_substituted_values(tmp_path):
    wtg = make_full_wtg(tmp_path, per=2)
    bad = wtg.blades["C"]["PS"][0].name
    reader = fake_reader(overrides={bad: {"LRFTargetDistance": 12.0}})
    seqs, omitted, notes = pl.build_sequences_with_excel(wtg, Path("x"), "WTG1", 5467, reader=reader)
    assert (tmp_path / "WTG1_inspection_data.xlsx").exists() and len(seqs) == 12
    seq = next(s for s in seqs if s.key == ("C", "PS"))
    assert seq.substituted_count == 1 and 4.0 <= seq.telemetry.distance_raw <= 5.0 and not seq.blocked
    assert sum(s.substituted_count for s in seqs) == 1  # las demás no dependen de sustituidos
    assert any("1 de 24 distancias sustituidas" in t for _, t in notes)


def test_launcher_blocks_manual_rule_when_excel_was_generated_without_shield(tmp_path):
    wtg = make_full_wtg(tmp_path, per=1)
    xl.generate(wtg, Path("x"), "WTG1", 1, shield=False, reader=fake_reader(distance=None))
    seqs, _, _ = pl.build_sequences_with_excel(wtg, Path("x"), "WTG1", 2, reader=fake_reader())
    assert all(s.blocked and "sin dato" in s.block_reason() for s in seqs)


def test_launcher_regenerates_unreadable_excel_and_falls_back_to_exif(tmp_path):
    wtg = make_full_wtg(tmp_path, per=1)
    target = tmp_path / "WTG1_inspection_data.xlsx"
    target.write_bytes(b"no es un xlsx")
    seqs, _, notes = pl.build_sequences_with_excel(wtg, Path("x"), "WTG1", 2, reader=fake_reader(distance=4.0))
    assert any("se genera de nuevo" in t for _, t in notes) and seqs[0].telemetry.distance_raw == 4.0
    assert xl.read_rows(target)[0][0] == "2"

    def boom(paths, exiftool, cancel="sin excel"):
        if cancel is None:  # solo la generación del Excel pasa `cancel`
            raise RuntimeError("exiftool")
        return fake_reader(distance=4.0)(paths, exiftool)

    target.unlink()
    seqs, _, notes = pl.build_sequences_with_excel(make_full_wtg(tmp_path, per=2), Path("x"), "WTG1", 2, reader=boom)
    assert any("EXIF de cada imagen" in t for _, t in notes) and seqs[0].telemetry.distance_raw == 4.0


def test_inspection_id_prefs_keep_email_and_are_per_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path / "ad"))
    assert prefs.load_inspection_id(tmp_path / "WTG1") == ""
    prefs.save_email("u@h.test")
    prefs.save_inspection_id(tmp_path / "WTG1", 5467)
    assert prefs.load_inspection_id(tmp_path / "WTG1") == "5467" and prefs.load_inspection_id(tmp_path / "WTG2") == ""
    assert prefs.load_email() == "u@h.test"
    prefs.save_email("")
    assert prefs.load_email() == "" and prefs.load_inspection_id(tmp_path / "WTG1") == "5467"


# --- pipeline del Importador ---

def test_processing_generates_excel_for_that_turbine_and_failure_is_not_fatal(app, monkeypatch, tmp_path):  # noqa: F811
    wtg = app.state.wtg
    prefs.save_inspection_id(wtg.path, 5467)
    real = xl.generate_safe
    calls = []

    def patched(w, exiftool, turbine, inspection_id="", **kw):
        calls.append((turbine, inspection_id))
        return real(w, exiftool, turbine, inspection_id, reader=fake_reader())

    monkeypatch.setattr(processing_module.hermes_excel, "generate_safe", patched)
    screen = show_processing(app, monkeypatch, FakeReconstruct(make_sections(app, tmp_path)))
    app.tasks.pump()
    assert calls == [(wtg.path.name, "5467")]
    assert (wtg.path / xl.excel_name(wtg.path.name)).exists()
    assert any("Excel de Hermes guardado" in line for line in screen.log_lines)


def test_processing_excel_failure_does_not_break_processing(app, monkeypatch, tmp_path):  # noqa: F811
    monkeypatch.setattr(processing_module.hermes_excel, "generate_safe",
                        lambda *a, **k: (None, [("warning", "No se pudo escribir X: ciérralo en Excel")]))
    screen = show_processing(app, monkeypatch, FakeReconstruct(make_sections(app, tmp_path)))
    app.tasks.pump()
    assert app.state.sections and any("Aviso: No se pudo escribir X" in line for line in screen.log_lines)


# --- InspectionId: actualización en sitio ---

def _cells(path):
    return [list(r) for r in openpyxl.load_workbook(path).active.iter_rows(values_only=True)]


def test_update_in_place_only_changes_inspection_id_and_keeps_random_values(tmp_path):
    wtg = make_full_wtg(tmp_path, per=2)
    bad = wtg.blades["A"]["LE"][0].name
    xl.generate(wtg, Path("x"), "WTG1", "", reader=fake_reader(overrides={bad: {"LRFTargetDistance": 0}}))
    path = tmp_path / "WTG1_inspection_data.xlsx"
    before = _cells(path)
    assert all(r[0] in (None, "") for r in before[1:])
    count = xl.update_workbook(path, inspection_id=5467)
    after = _cells(path)
    assert count == 24 and after[0] == before[0]
    assert all(r[0] == "5467" and isinstance(r[0], str) for r in after[1:])
    assert [r[1:] for r in after] == [r[1:] for r in before]  # resto idéntico, aleatorios incluidos
    assert not list(tmp_path.glob(".xlsx_*.tmp"))


def test_changing_inspection_id_updates_column_again_without_new_randoms(tmp_path):
    wtg = make_full_wtg(tmp_path, per=1)
    bad = wtg.blades["B"]["TE"][0].name
    xl.generate(wtg, Path("x"), "WTG1", "", reader=fake_reader(overrides={bad: {"LRFTargetDistance": None}}))
    seqs1, _, notes1 = pl.build_sequences_with_excel(wtg, Path("x"), "WTG1", 111, reader=fake_reader())
    seqs2, _, notes2 = pl.build_sequences_with_excel(wtg, Path("x"), "WTG1", 222, reader=fake_reader())
    rows = xl.read_rows(tmp_path / "WTG1_inspection_data.xlsx")
    assert {r[0] for r in rows} == {"222"}
    assert [s.telemetry.distance_raw for s in seqs1] == [s.telemetry.distance_raw for s in seqs2]
    assert any("Excel actualizado con InspectionId 111 (12 filas)" in t for _, t in notes1)
    assert any("Excel actualizado con InspectionId 222 (12 filas)" in t for _, t in notes2)


def test_missing_excel_is_generated_with_the_id(tmp_path):
    wtg = make_full_wtg(tmp_path, per=1)
    seqs, _, notes = pl.build_sequences_with_excel(wtg, Path("x"), "WTG1", 77, reader=fake_reader())
    assert {r[0] for r in xl.read_rows(tmp_path / "WTG1_inspection_data.xlsx")} == {"77"} and len(seqs) == 12
    assert any("Excel generado con InspectionId 77" in t for _, t in notes)


def test_locked_excel_raises_clear_error_and_keeps_file(tmp_path, monkeypatch):
    wtg = make_full_wtg(tmp_path, per=1)
    xl.generate(wtg, Path("x"), "WTG1", "", reader=fake_reader())
    path = tmp_path / "WTG1_inspection_data.xlsx"
    before = path.read_bytes()
    monkeypatch.setattr(os, "replace", lambda a, b: (_ for _ in ()).throw(PermissionError(13, "abierto")))
    with pytest.raises(xl.ExcelWriteError) as err:
        pl.build_sequences_with_excel(wtg, Path("x"), "WTG1", 5, reader=fake_reader())
    assert "ciérralo" in str(err.value) and path.read_bytes() == before
    assert not list(tmp_path.glob(".xlsx_*.tmp"))


def test_api_payload_matches_excel_values_exactly(tmp_path):
    from nexus_desktop.hermes.uploader import HermesUploader
    from tests.test_hermes_client import FakeHttp, Resp, token_resp
    from nexus_desktop.hermes.client import HermesClient

    wtg = make_full_wtg(tmp_path, per=2)
    names = [wtg.blades["A"]["LE"][0].name, wtg.blades["C"]["SS"][0].name]
    xl.generate(wtg, Path("x"), "WTG1", "", reader=fake_reader(
        overrides={names[0]: {"LRFTargetDistance": 0}, names[1]: {"LRFTargetDistance": 12}}))
    seqs, omitted, _ = pl.build_sequences_with_excel(wtg, Path("x"), "WTG1", 9, reader=fake_reader())
    plan = pl.UploadPlan(9, "WTG1", seqs, omitted)
    http = FakeHttp({"connect/token": [token_resp()], "/sequences$": [Resp(200)], "/images/": [Resp(200)],
                     "/complete": [Resp(200)]})
    c = HermesClient(http=http, sleep=lambda s: None)
    c.login("u@h.test", "pw-hermes-1")
    HermesUploader(c, plan).run()
    sent = {(k["json"]["bladeSide"], u.split("/blades/")[1][0], i["imageFileName"]):
            i["droneStandardModel"]["measuredDistanceToBlade"]
            for m, u, k in http.calls if u.endswith("/sequences") for i in k["json"]["images"]}
    rows = xl.read_rows(tmp_path / "WTG1_inspection_data.xlsx")
    expected = {(r[3], r[2], Path(r[4]).name): r[12] for r in rows}
    assert sent == expected  # cada imagen envía exactamente lo del Excel, sin volver a sortear


# ---------------------------------------------------------------- Single Stop
from nexus_desktop.singlestop.model import (DIST_MEASURED, DIST_PLANNED, SOURCE_EXCEL, SOURCE_NEXUS,  # noqa: E402
                                            Shot, SingleStopInspection)


def ss_shot(folder, blade="A", face="LE", order=0, *, name=None, distance=10.4, kind=DIST_MEASURED,
            pitch=-66.0, yaw=-10.0, lat=1.0, lon=2.0, alt=50.0):
    return Shot(folder / blade / face / (name or f"IMG_{blade}{face}{order}.JPG"), blade, face, order, lat, lon,
                alt, yaw, pitch, distance, kind, order * 2.0)


def ss_inspection(tmp_path, shots, source=SOURCE_NEXUS):
    return SingleStopInspection(tmp_path, source, "T01", 82.0, shots)


def ss_exif(shots, **over):
    return {s.path: good_meta(**over) for s in shots}


def test_single_stop_rows_keep_real_distances_above_7_m(tmp_path):
    shots = [ss_shot(tmp_path, distance=10.4)]
    rows, warnings = xl.build_rows_single_stop(ss_inspection(tmp_path, shots), ss_exif(shots), "T01")
    assert rows[0][12] == 10.4  # el blindado lo cambiaría por 4-5 m
    assert not warnings


def test_single_stop_rows_use_flight_pitch_and_yaw_over_exif(tmp_path):
    shots = [ss_shot(tmp_path, pitch=-66.0, yaw=-10.0)]
    rows, _ = xl.build_rows_single_stop(ss_inspection(tmp_path, shots),
                                        ss_exif(shots, GimbalPitchDegree=0, GimbalYawDegree=45), "T01")
    assert rows[0][8] == -66.0 and rows[0][10] == 350.0  # yaw normalizado a [0, 360)
    assert rows[0][9] == -170.0  # roll del EXIF


def test_single_stop_rows_fall_back_to_exif_pitch_yaw_and_empty_roll(tmp_path):
    shots = [ss_shot(tmp_path, pitch=None, yaw=None)]
    exif = {shots[0].path: {"GPSLatitude": 3.0, "GPSLongitude": 4.0, "GPSAltitude": 9.0,
                            "GimbalPitchDegree": -30, "GimbalYawDegree": 90}}
    rows, _ = xl.build_rows_single_stop(ss_inspection(tmp_path, shots), exif, "T01")
    assert rows[0][8] == -30 and rows[0][10] == 90 and rows[0][9] is None  # sin alabeo: celda vacía, no 0


def test_single_stop_rows_use_exif_gps_when_present(tmp_path):
    shots = [ss_shot(tmp_path, lat=1.0, lon=2.0, alt=50.0)]
    rows, _ = xl.build_rows_single_stop(ss_inspection(tmp_path, shots), ss_exif(shots), "T01")
    assert rows[0][5:8] == (10.5, -80.25, 123.4)
    rows, _ = xl.build_rows_single_stop(ss_inspection(tmp_path, shots), {shots[0].path: None}, "T01")
    assert rows[0][5:8] == (1.0, 2.0, 50.0)


def test_single_stop_planned_distance_is_warned(tmp_path):
    shots = [ss_shot(tmp_path, order=i, kind=DIST_PLANNED, distance=9.0) for i in range(5)]
    rows, warnings = xl.build_rows_single_stop(ss_inspection(tmp_path, shots), ss_exif(shots), "T01")
    assert [r[12] for r in rows] == [9.0] * 5
    assert any("Distancia tomada del plan de vuelo: 5 imagen(es)" in w and "…" in w for w in warnings)


def test_single_stop_missing_distance_is_empty_and_warned(tmp_path):
    shots = [ss_shot(tmp_path, distance=None, kind=None)]
    rows, warnings = xl.build_rows_single_stop(ss_inspection(tmp_path, shots), ss_exif(shots), "T01")
    assert rows[0][12] is None
    assert any("Sin distancia" in w and "1 imagen(es)" in w for w in warnings)


def test_single_stop_rows_have_the_13_columns_in_order_and_direction_by_face(tmp_path):
    shots = [ss_shot(tmp_path, "B", "SS", 0), ss_shot(tmp_path, "A", "PS", 0), ss_shot(tmp_path, "A", "TE", 1),
             ss_shot(tmp_path, "A", "TE", 0), ss_shot(tmp_path, "A", "LE", 0)]
    rows, _ = xl.build_rows_single_stop(ss_inspection(tmp_path, shots), ss_exif(shots), "T01", 77)
    assert all(len(r) == 13 for r in rows)
    assert [(r[2], r[3]) for r in rows] == [("A", "LeadingEdge"), ("A", "TrailingEdge"), ("A", "TrailingEdge"),
                                            ("A", "PressureSide"), ("B", "SuctionSide")]
    assert [r[4] for r in rows[1:3]] == ["A/TrailingEdge/IMG_ATE0.JPG", "A/TrailingEdge/IMG_ATE1.JPG"]
    assert rows[0][:2] == ("77", "T01")
    assert [r[11] for r in rows] == ["RootToTip", "RootToTip", "RootToTip", "TipToRoot", "TipToRoot"]


def test_generate_single_stop_does_not_overwrite_the_original_excel(tmp_path):
    original = tmp_path / "T01_inspection_data.xlsx"
    original.write_bytes(b"original")
    shots = [ss_shot(tmp_path)]

    def reader(*a, **k):
        raise AssertionError("no debe leer EXIF")

    res = xl.generate_single_stop(ss_inspection(tmp_path, shots, SOURCE_EXCEL), Path("x"), "T01", reader=reader)
    assert res is None and original.read_bytes() == b"original"


def test_generate_single_stop_writes_workbook_for_nexus_source(tmp_path):
    shots = [ss_shot(tmp_path, order=i, distance=11.0) for i in range(2)]

    def reader(paths, exiftool, cancel=None):
        return ss_exif(shots)

    res = xl.generate_single_stop(ss_inspection(tmp_path, shots), Path("x"), "T01", 5, reader=reader)
    assert res.path == tmp_path / "T01_inspection_data.xlsx" and res.substitutions == []
    assert xl.read_rows(res.path) == [tuple(r) for r in res.rows] and len(res.rows) == 2
    assert res.rows[0][12] == 11.0 and res.total_distances == 2


def test_generate_single_stop_write_error_raises(tmp_path):
    shots = [ss_shot(tmp_path)]
    insp = SingleStopInspection(tmp_path / "missing", SOURCE_NEXUS, "T01", 82.0, shots)
    with pytest.raises(xl.ExcelWriteError):
        xl.generate_single_stop(insp, Path("x"), "T01", reader=lambda p, e, cancel=None: ss_exif(shots))


def test_standard_shield_is_unchanged(tmp_path):
    wtg = make_full_wtg(tmp_path, per=1)
    exif = {p: good_meta(LRFTargetDistance=9.0) for f in wtg.blades["A"].values() for p in f}
    rows, _, subs = xl.build_rows(wtg, exif, "T", shield=True, rng=random.Random(1))
    assert 4.0 <= rows[0][12] <= 5.0 and subs


def test_single_stop_missing_pitch_and_yaw_leave_empty_cells_and_warn(tmp_path):
    shots = [ss_shot(tmp_path, pitch=None, yaw=None)]
    for exif in ({shots[0].path: None}, {shots[0].path: {"GPSLatitude": 3.0, "GPSLongitude": 4.0, "GPSAltitude": 9.0}}):
        rows, warnings = xl.build_rows_single_stop(ss_inspection(tmp_path, shots), exif, "T01")
        assert rows[0][8] is None and rows[0][10] is None
        assert any("Sin inclinación de cámara (celda vacía)" in w and shots[0].path.name in w for w in warnings)
        assert any("Sin rumbo" in w and shots[0].path.name in w for w in warnings)


def test_single_stop_non_finite_distance_is_empty_and_warned(tmp_path):
    shots = [ss_shot(tmp_path, distance=float("nan")), ss_shot(tmp_path, order=1, distance=float("inf"))]
    rows, warnings = xl.build_rows_single_stop(ss_inspection(tmp_path, shots), ss_exif(shots), "T01")
    assert [r[12] for r in rows] == [None, None]
    assert any("Sin distancia" in w and "2 imagen(es)" in w for w in warnings)


def test_single_stop_real_zero_pitch_and_yaw_are_not_warned(tmp_path):
    shots = [ss_shot(tmp_path, pitch=0.0, yaw=0.0)]
    rows, warnings = xl.build_rows_single_stop(ss_inspection(tmp_path, shots), {shots[0].path: None}, "T01")
    assert rows[0][8] == 0 and rows[0][10] == 0
    assert not any("Sin inclinación de cámara" in w or "Sin rumbo" in w for w in warnings)


def test_single_stop_non_finite_or_none_angles_do_not_hide_exif_alias_keys(tmp_path):
    nan = float("nan")
    for shot_angle in (nan, None):
        shots = [ss_shot(tmp_path, pitch=shot_angle, yaw=shot_angle)]
        exif = {shots[0].path: {"CameraPitch": 5.0, "FlightYawDegree": 40.0}}
        rows, warnings = xl.build_rows_single_stop(ss_inspection(tmp_path, shots), exif, "T01")
        assert rows[0][8] == 5.0 and rows[0][10] == 40.0
        assert not any("Sin inclinación de cámara" in w or "Sin rumbo" in w for w in warnings)


def test_single_stop_nan_angles_without_exif_leave_empty_cells_and_warn(tmp_path):
    shots = [ss_shot(tmp_path, pitch=float("nan"), yaw=float("nan"))]
    rows, warnings = xl.build_rows_single_stop(ss_inspection(tmp_path, shots), {shots[0].path: None}, "T01")
    assert rows[0][8] is None and rows[0][10] is None
    assert any("Sin inclinación de cámara" in w and shots[0].path.name in w for w in warnings)
    assert any("Sin rumbo" in w and shots[0].path.name in w for w in warnings)
