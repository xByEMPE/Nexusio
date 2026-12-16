"""Pantalla de importar con una carpeta Single Stop que solo tiene las fotos (origen «carpeta de fotos»)."""
from pathlib import Path

import pytest

from nexus_desktop.singlestop.model import SOURCE_PHOTOS
from nexus_desktop.ui.screens import import_ as import_module
from nexus_desktop.ui.screens.import_ import ImportScreen
from nexus_desktop.ui.screens.processing import ProcessingScreen
from tests.test_ui_import import ASSETS, FULL, PROJECT, cache_project, import_folder, make_wtg, ready_to_continue


@pytest.fixture
def app(ui_app, monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    cache_project()
    ui_app.state.project = PROJECT
    ui_app.state.asset = ASSETS[0]
    monkeypatch.setattr(ProcessingScreen, "start", lambda self: None)
    return ui_app


def _reader(calls):
    def read(paths, exiftool, cancel=None):
        calls.append(exiftool)
        out = {}
        for i, p in enumerate(sorted(paths)):
            out[Path(p)] = {"GPSLatitude": 40.0 + 1e-5 * i, "GPSLongitude": -3.0, "GPSAltitude": 100.0,
                            "GimbalPitchDegree": -10.0, "GimbalYawDegree": 150.0, "LRFTargetDistance": 10.5,
                            "DateTimeOriginal": f"2026:09:08 08:{i // 60:02d}:{i % 60:02d}"}
        return out
    return read


def _single_stop_import(app, folder):
    screen = app.show(ImportScreen)
    screen.single_stop_radio.invoke()
    screen.load_folder(folder)
    app.tasks.pump()
    return screen


def test_photo_only_folder_loads_in_single_stop_and_can_continue(app, tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(import_module, "resolve_exiftool", lambda: Path("exiftool.exe"))
    monkeypatch.setattr(import_module, "read_exif_batch", _reader(calls))
    folder = make_wtg(tmp_path / "WTG-01", FULL)
    screen = _single_stop_import(app, folder)
    assert calls == [Path("exiftool.exe")]
    assert screen._ss_error is None
    assert screen.inspection is not None and screen.inspection.source == SOURCE_PHOTOS
    assert len(screen.inspection.shots) == 24
    assert "No se encontró el Excel" not in screen.status_label.cget("text")
    ready_to_continue(app, screen)
    assert screen.continue_button.instate(["!disabled"])
    screen.continue_button.invoke()
    app.tasks.pump()
    assert isinstance(app.current, ProcessingScreen) and app.state.source == SOURCE_PHOTOS


def test_photo_only_folder_without_exiftool_explains(app, tmp_path, monkeypatch):
    monkeypatch.setattr(import_module, "resolve_exiftool", lambda: None)
    monkeypatch.setattr(import_module, "read_exif_batch", lambda *a, **k: pytest.fail("sin exiftool no se lee"))
    screen = _single_stop_import(app, make_wtg(tmp_path / "WTG-01", FULL))
    status = screen.status_label.cget("text")
    assert "No se encontró exiftool" in status and "No se encontró el Excel" not in status
    assert str(screen.status_label.cget("foreground")) == import_module.TOKENS["critical"]
    ready_to_continue(app, screen)
    assert screen.continue_button.instate(["disabled"])


def test_photo_only_folder_does_not_switch_to_single_stop_by_itself(app, tmp_path, monkeypatch):
    monkeypatch.setattr(import_module, "read_exif_batch", lambda *a, **k: pytest.fail("en Standard no se lee"))
    screen = import_folder(app, make_wtg(tmp_path / "WTG-01", FULL))
    assert screen.method_var.get() == "standard" and screen.inspection is None


def test_single_stop_reading_shows_the_busy_text(app, tmp_path, monkeypatch):
    monkeypatch.setattr(import_module, "resolve_exiftool", lambda: Path("exiftool.exe"))
    monkeypatch.setattr(import_module, "read_exif_batch", _reader([]))
    screen = app.show(ImportScreen)
    screen.single_stop_radio.invoke()
    screen.load_folder(make_wtg(tmp_path / "WTG-01", FULL))
    assert screen.status_label.cget("text") == import_module.READING_SINGLE_STOP   # antes de terminar
    app.tasks.pump()
    assert screen.status_label.cget("text") != import_module.READING_SINGLE_STOP


# --- Procesamiento: al terminar se escribe el Excel de la inspección ---------------------------

@pytest.fixture
def proc_app(ui_app, monkeypatch, tmp_path):
    from tests import test_singlestop_ui_process as ui_process
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    cache_project()
    ui_app.state.project, ui_app.state.asset = PROJECT, ASSETS[0]
    for module in (ui_process.processing_module, ui_process.results_module):
        monkeypatch.setattr(module, "resolve_exiftool", lambda: ui_process.EXIFTOOL)
        monkeypatch.setattr(module, "load_segmenter", lambda: (None, None))
    return ui_app


def test_processing_writes_the_inspection_excel_for_the_photo_origin(proc_app, monkeypatch, tmp_path):
    from tests import test_singlestop_ui_process as ui_process
    insp = ui_process.single_stop_state(proc_app, tmp_path, source=SOURCE_PHOTOS, sections=False)
    produced = ui_process.real_reconstruct(insp, insp.folder)
    monkeypatch.setattr(ui_process.processing_module, "reconstruct_single_stop", lambda *a, **k: produced)
    real = ui_process.excel_module.generate_single_stop
    monkeypatch.setattr(ui_process.processing_module.hermes_excel, "generate_single_stop",
                        lambda *a, **k: real(*a, reader=ui_process.fake_exif(), **k))
    screen = proc_app.show(ProcessingScreen)
    proc_app.tasks.pump()
    target = insp.folder / ui_process.excel_module.excel_name(ui_process.TURBINE)
    assert target.is_file()
    rows = ui_process.excel_module.read_rows(target)
    assert len(rows) == len(insp.shots) and all(len(r) == 13 for r in rows)
    assert "Se conserva el Excel original de la carpeta." not in screen.log_lines
    assert proc_app.state.single_stop.source == SOURCE_PHOTOS
