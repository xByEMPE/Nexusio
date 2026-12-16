"""Subida de una carpeta Single Stop a la plataforma externa: método detectado, distancias reales (hasta
30 m) que no se reescriben ni se sustituyen, y el Excel Single Stop cuando no hay Excel."""
import json
import math
from pathlib import Path

import pytest

from nexus_desktop.domain.wtg_folder import scan_wtg
from nexus_desktop.hermes import excel as xl
from nexus_desktop.hermes import plan as planmod
from nexus_desktop.hermes import telemetry as tel
from nexus_desktop.singlestop.model import METHOD_SINGLE_STOP, METHOD_STANDARD
from nexus_desktop.singlestop.photo_source import load_photo_folder
from nexus_desktop.ui.screens import hermes_upload as hu
from nexus_desktop.ui.screens.hermes_upload import HermesUploadScreen
from tests.test_hermes_core import good_meta, make_wtg
from tests.test_hermes_ui import setup_app
from tests.test_singlestop_excel_source import _tilted, _vertical, make_folder, row
from tests.test_singlestop_photo_source import EXIFTOOL, meta, photo_folder, tilted_face

def _fail_reader(*_a, **_k):
    pytest.fail("no debía leer los metadatos de las fotos")


# --- detección del método -------------------------------------------------------------------------

def _sub(tmp_path, name):
    d = tmp_path / name
    d.mkdir()
    return d


def _ready(folder, method):
    (folder / f"{folder.name.replace(' ', '')}_inspeccion_lista.json").write_text(
        json.dumps({"version": 1, "method": method}), encoding="utf-8")


def test_app_state_method_wins_over_everything(tmp_path):
    folder = make_folder(tmp_path, _vertical("A") + _vertical("B") + _vertical("C"))
    _ready(folder, METHOD_STANDARD)
    method, _why = planmod.detect_method(folder, app_method=METHOD_SINGLE_STOP, reader=_fail_reader)
    assert method == METHOD_SINGLE_STOP


def test_ready_file_method_comes_first(tmp_path):
    folder = make_folder(tmp_path, _tilted("A") + _tilted("B") + _tilted("C"))   # parece Single Stop
    _ready(folder, METHOD_STANDARD)
    (folder / "_single_stop.json").write_text("{}", encoding="utf-8")
    assert planmod.detect_method(folder, reader=_fail_reader) == (METHOD_STANDARD, planmod.WHY_READY)
    _ready(folder, METHOD_SINGLE_STOP)
    assert planmod.detect_method(folder, reader=_fail_reader)[0] == METHOD_SINGLE_STOP


def test_nexus_sidecar_means_single_stop(tmp_path):
    folder = make_folder(tmp_path, _vertical("A") + _vertical("B") + _vertical("C"))
    (folder / "_single_stop.json").write_text("{}", encoding="utf-8")
    assert planmod.detect_method(folder, reader=_fail_reader) == (METHOD_SINGLE_STOP, planmod.WHY_SIDECAR)


def test_reconstruction_summary_with_method_decides(tmp_path):
    folder = make_folder(tmp_path, _vertical("A") + _vertical("B") + _vertical("C"))
    (folder / "T01_reconstruction.json").write_text(json.dumps({"version": 1, "method": "single_stop"}),
                                                     encoding="utf-8")
    assert planmod.detect_method(folder, reader=_fail_reader) == (METHOD_SINGLE_STOP, planmod.WHY_SUMMARY)


def test_standard_summary_without_method_does_not_decide(tmp_path):
    folder = make_folder(tmp_path, _tilted("A") + _tilted("B") + _tilted("C"))
    (folder / "T01_reconstruction.json").write_text(json.dumps({"version": 1, "sections": []}), encoding="utf-8")
    assert planmod.detect_method(folder, reader=_fail_reader) == (METHOD_SINGLE_STOP, planmod.WHY_EXCEL)


def test_excel_rows_geometry_decides(tmp_path):
    standard = make_folder(_sub(tmp_path, "s"), _vertical("A") + _vertical("B") + _vertical("C"))
    single = make_folder(_sub(tmp_path, "o"), _tilted("A") + _vertical("B") + _tilted("C"))
    assert planmod.detect_method(standard, reader=_fail_reader) == (METHOD_STANDARD, planmod.WHY_EXCEL)
    assert planmod.detect_method(single, reader=_fail_reader) == (METHOD_SINGLE_STOP, planmod.WHY_EXCEL)


def test_photo_geometry_decides_when_there_is_no_excel(tmp_path):
    metas = {}
    for blade in ("A", "B", "C"):
        metas.update({(blade, "LE", f"{blade}{i}.JPG"): meta(alt=100.0 + 10 * i, time=f"2026:09:08 08:00:0{i}")
                      for i in range(4)})
    standard, reader_s = photo_folder(tmp_path / "s", metas)
    single, reader_o = photo_folder(tmp_path / "o", tilted_face("A", "LE"))
    assert planmod.detect_method(standard, exiftool=EXIFTOOL, reader=reader_s) == (METHOD_STANDARD,
                                                                                   planmod.WHY_PHOTOS)
    assert planmod.detect_method(single, exiftool=EXIFTOOL, reader=reader_o) == (METHOD_SINGLE_STOP,
                                                                                 planmod.WHY_PHOTOS)


def test_nothing_to_go_on_is_standard(tmp_path):
    no_gps = make_folder(_sub(tmp_path, "g"), [row("A", "LE", f"A_image{i}.jpg", lat=None, lon=None) for i in range(4)])
    assert planmod.detect_method(no_gps, reader=_fail_reader) == (METHOD_STANDARD, planmod.WHY_DEFAULT)
    photos, _reader = photo_folder(tmp_path / "p", tilted_face("A", "LE"))
    assert planmod.detect_method(photos, exiftool=None, reader=_fail_reader) == (METHOD_STANDARD,
                                                                                 planmod.WHY_DEFAULT)

    def broken(*_a, **_k):
        raise FileNotFoundError("exiftool")
    assert planmod.detect_method(photos, exiftool=EXIFTOOL, reader=broken)[0] == METHOD_STANDARD


# --- regla de distancia ----------------------------------------------------------------------------

def _seq(distances, method):
    images = [Path(f"img{i}.jpg") for i in range(len(distances))]
    max_m = planmod.distance_max(method)
    by_image = {p.name: tel.from_exif(good_meta(LRFTargetDistance=d), max_distance=max_m)
                for p, d in zip(images, distances)}
    return planmod.SequencePlan("A", "LE", images, by_image[images[0].name], by_image=by_image, method=method)


@pytest.mark.parametrize("bad", [0, None, math.nan, math.inf, 30.5])
def test_single_stop_rule_is_up_to_30_m_without_substitution(bad):
    good = _seq([10.4, 11.2, 30], METHOD_SINGLE_STOP)
    assert not good.needs_distance and not good.blocked
    assert not any("Distancia" in w for w in good.telemetry.warnings)
    assert [i["droneStandardModel"]["measuredDistanceToBlade"] for i in good.payload()["images"]] == [10.4, 11.2, 30]
    seq = _seq([10.4, bad], METHOD_SINGLE_STOP)
    assert seq.needs_distance and seq.blocked and "30 m" in seq.block_reason()
    seq.substitute_default = True                         # en Single Stop no hay sustitución
    assert seq.blocked and seq.fix_value() is None and "4.5" not in seq.block_reason()
    seq.distance_override = planmod.parse_distance("12,5", planmod.distance_max(METHOD_SINGLE_STOP))
    assert not seq.blocked
    assert [i["droneStandardModel"]["measuredDistanceToBlade"] for i in seq.payload()["images"]] == [10.4, 12.5]


def test_standard_rule_is_unchanged():
    seq = _seq([9], METHOD_STANDARD)
    assert seq.needs_distance and "hasta 7 m" in seq.block_reason() and "sustituir por 4.5 m" in seq.block_reason()
    with pytest.raises(ValueError, match="hasta 7 m"):
        planmod.parse_distance("9")
    assert planmod.distance_max(METHOD_STANDARD) == tel.DISTANCE_MAX_M == 7


# --- pantalla de subida ----------------------------------------------------------------------------

def open_screen(ui_app, monkeypatch, folder, reader=None):
    http = setup_app(ui_app)
    ui_app.advanced.unlock()
    ui_app.hermes.login("u@hermes.test", "p-hermes-1")
    monkeypatch.setattr(hu, "resolve_exiftool", lambda: EXIFTOOL)
    monkeypatch.setattr(planmod, "read_exif_batch", reader or _fail_reader)
    screen = ui_app.show(HermesUploadScreen)
    screen._load_folder(folder)
    ui_app.tasks.pump()
    return http, screen


def _preview(ui_app, screen):
    screen.id_entry.insert(0, "496")
    screen.preview()
    ui_app.tasks.pump()


def _sent_distances(http):
    out = []
    for method, url, kw in http.calls:
        if method == "POST" and url.endswith("/sequences"):
            out.append([(i["imageFileName"], i["droneStandardModel"]) for i in kw["json"]["images"]])
    return out


def single_stop_folder(tmp_path, distances=(10.4, 11.2, 10.4, 10.4), no_angles_first=True):
    """Carpeta de fotos Single Stop (A/LE inclinada) con su Excel Single Stop ya escrito por el importador."""
    metas = tilted_face("A", "LE", n=len(distances))
    for key, d in zip(sorted(metas), distances):
        metas[key] = {**metas[key], "LRFTargetDistance": d} if d is not None else {
            k: v for k, v in metas[key].items() if k != "LRFTargetDistance"}
    first = sorted(metas)[0]
    if no_angles_first:
        metas[first] = {k: v for k, v in metas[first].items() if not k.startswith("Gimbal")}
    folder, reader = photo_folder(tmp_path, metas)
    return folder, reader, first[2]


def _write_single_stop_excel(folder, reader):
    photos = load_photo_folder(folder, EXIFTOOL, reader)
    return xl.generate_single_stop(photos, EXIFTOOL, "WTG-07", reader=reader).path


def test_single_stop_real_distances_are_kept_in_the_file_and_sent_as_they_are(ui_app, tmp_path, monkeypatch):
    folder, reader, first = single_stop_folder(tmp_path)
    path = _write_single_stop_excel(folder, reader)
    http, screen = open_screen(ui_app, monkeypatch, folder)
    assert screen.method == METHOD_SINGLE_STOP and "Método: Single Stop" in screen.method_label.cget("text")
    _preview(ui_app, screen)
    seq = screen.plan.sequences[0]
    assert not seq.needs_distance and not seq.blocked and screen.plan.method == METHOD_SINGLE_STOP
    monkeypatch.setattr(hu.messagebox, "askokcancel", lambda *a, **k: True)
    screen.start_upload()
    ui_app.tasks.pump()
    sent = _sent_distances(http)[0]
    assert [m["measuredDistanceToBlade"] for _n, m in sent] == [10.4, 11.2, 10.4, 10.4]
    first_sent = dict(sent)[first]
    assert (first_sent["pitch"], first_sent["roll"], first_sent["yaw"]) == (0.0, 0.0, 0.0)   # celda vacía -> 0
    rows = xl.read_rows(path)
    assert [r[12] for r in rows] == [10.4, 11.2, 10.4, 10.4]                         # nunca reescritas
    assert {r[0] for r in rows} == {"496"}                                           # ID sincronizado
    assert next(r for r in rows if r[4].endswith(first))[8:11] == (None, None, None)  # sigue vacía


def test_single_stop_manual_fix_only_fills_the_invalid_cell(ui_app, tmp_path, monkeypatch):
    folder, reader, _first = single_stop_folder(tmp_path, distances=(10.4, 11.2, None, 10.4), no_angles_first=False)
    path = _write_single_stop_excel(folder, reader)
    http, screen = open_screen(ui_app, monkeypatch, folder)
    _preview(ui_app, screen)
    seq = screen.plan.sequences[0]
    assert seq.needs_distance and seq.blocked
    screen.tree.selection_set(screen.tree.get_children()[0])
    ui_app.update()
    assert screen.substitute_check.instate(["disabled"])          # sin sustitución en Single Stop
    screen.distance_entry.insert(0, "12")                          # > 7 m: válido en Single Stop
    screen.apply_distance()
    assert seq.distance_override == 12 and not seq.blocked
    monkeypatch.setattr(hu.messagebox, "askokcancel", lambda *a, **k: True)
    screen.start_upload()
    ui_app.tasks.pump()
    assert [m["measuredDistanceToBlade"] for _n, m in _sent_distances(http)[0]] == [10.4, 11.2, 12, 10.4]
    assert [r[12] for r in xl.read_rows(path)] == [10.4, 11.2, 12, 10.4]


def test_single_stop_preview_without_excel_writes_the_single_stop_excel(ui_app, tmp_path, monkeypatch):
    folder, reader, first = single_stop_folder(tmp_path)
    ui_app.state.wtg = scan_wtg(folder)
    ui_app.state.method = METHOD_SINGLE_STOP                       # viene del procesamiento: gana
    _http, screen = open_screen(ui_app, monkeypatch, folder, reader=reader)
    assert screen.method == METHOD_SINGLE_STOP and planmod.WHY_APP in screen.method_label.cget("text")
    _preview(ui_app, screen)
    rows = xl.read_rows(folder / xl.excel_name("WTG-07"))
    assert [r[12] for r in rows] == [10.4, 11.2, 10.4, 10.4] and {r[0] for r in rows} == {"496"}
    assert next(r for r in rows if r[4].endswith(first))[8:11] == (None, None, None)
    assert not any(s.blocked for s in screen.plan.sequences)


def test_single_stop_preview_without_excel_shows_the_load_error(ui_app, tmp_path, monkeypatch):
    metas = {k: {kk: vv for kk, vv in m.items() if not kk.startswith("Gimbal")}
             for k, m in tilted_face("A", "LE").items()}
    folder, reader = photo_folder(tmp_path, metas)
    ui_app.state.wtg = scan_wtg(folder)
    ui_app.state.method = METHOD_SINGLE_STOP
    _http, screen = open_screen(ui_app, monkeypatch, folder, reader=reader)
    _preview(ui_app, screen)
    assert screen.plan is None and "orientación" in screen.form_status.cget("text")
    assert not list(folder.glob("*.xlsx"))                        # nunca un Excel Standard


def test_standard_folder_with_9_m_keeps_todays_treatment(ui_app, tmp_path, monkeypatch):
    wtg = make_wtg(tmp_path / "WTG 25")
    path = wtg.path / xl.excel_name("WTG-25")
    xl.generate(wtg, Path("x"), "WTG-25", "", shield=False,
                reader=lambda paths, exe, cancel=None: {p: good_meta(LRFTargetDistance=9) for p in paths})
    http, screen = open_screen(ui_app, monkeypatch, wtg.path)
    assert screen.method == METHOD_STANDARD and "Método: Standard" in screen.method_label.cget("text")
    _preview(ui_app, screen)
    assert all(s.blocked for s in screen.plan.sequences)
    first = screen.tree.get_children()[0]
    assert "hasta 7 m" in str(screen.tree.item(first, "values")[-1])
    for i in range(len(screen.plan.sequences)):
        screen.tree.selection_set(screen.tree.get_children()[i])   # la tabla se rehace tras cada cambio
        ui_app.update()
        assert screen.substitute_check.instate(["!disabled"])
        screen.substitute_check.state(["selected"])
        screen.toggle_substitute()
    monkeypatch.setattr(hu.messagebox, "askokcancel", lambda *a, **k: True)
    screen.start_upload()
    ui_app.tasks.pump()
    assert {m["measuredDistanceToBlade"] for seq in _sent_distances(http) for _n, m in seq} == {4.5}
    rows = xl.read_rows(path)
    assert {r[12] for r in rows} == {4.5} and {r[0] for r in rows} == {"496"}
