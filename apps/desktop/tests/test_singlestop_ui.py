"""Pantalla de importar con el selector de método (Standard / Single Stop) y la importación de Nexus App."""
import os
from datetime import timedelta
from pathlib import Path

import pytest
from PIL import Image

from nexus_desktop.domain.marking import MarkingState
from nexus_desktop.singlestop.model import DIST_MEASURED, SOURCE_NEXUS, Shot, SingleStopInspection
from nexus_desktop.singlestop.organize import SIDECAR, has_id_photo, save_sidecar
from nexus_desktop.ui.screens import import_ as import_module
from nexus_desktop.ui.screens import nexus_import
from nexus_desktop.ui.screens.import_ import ImportScreen
from nexus_desktop.ui.screens.marking import MarkingScreen
from nexus_desktop.ui.screens.processing import ProcessingScreen
from tests.test_singlestop_excel_source import _tilted, _vertical, make_folder
from tests.test_singlestop_nexus_source import T0, flight_json, write
from tests.test_ui_import import (
    ASSETS, FULL, PROJECT, cache_project, confirm, import_folder, make_wtg, ready_to_continue)


@pytest.fixture
def app(ui_app, monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    cache_project()
    ui_app.state.project = PROJECT
    ui_app.state.asset = ASSETS[0]
    # En esta tarea el procesamiento aún no sabe de Single Stop: solo se prueba la navegación.
    monkeypatch.setattr(ProcessingScreen, "start", lambda self: None)
    return ui_app


def ss_folder(root: Path, name="WTG-01", layout=None, with_id=True, warnings=(), blade_length=82.0) -> Path:
    """Carpeta ordenada de Nexus App (fotos reales + `_single_stop.json`)."""
    layout = FULL if layout is None else layout
    folder = make_wtg(root / name, layout, with_id=with_id)
    shots = [Shot(path=folder / f"Blade {blade}" / face / f"DJI_{i:04d}.JPG", blade=blade, face=face, order=i,
                  lat=40.0, lon=-3.0, alt_m=50.0, yaw_deg=90.0, pitch_deg=-10.0, distance_m=5.0,
                  distance_kind=DIST_MEASURED, root_m=10.0 + i)
             for blade, faces in layout.items() for face, n in faces.items() for i in range(n)]
    save_sidecar(SingleStopInspection(folder=folder, source=SOURCE_NEXUS, turbine=name, blade_length_m=blade_length,
                                      shots=shots, warnings=list(warnings)))
    return folder


def shown(widget) -> bool:
    return widget.winfo_manager() != ""


# --- Selector ---------------------------------------------------------------------------------

def test_selector_defaults_to_standard_and_standard_flow_goes_to_marking(app, tmp_path):
    screen = app.show(ImportScreen)
    assert screen.method_var.get() == "standard"
    assert screen.standard_radio.cget("text") == "Standard"
    assert screen.single_stop_radio.cget("text") == "Single Stop"
    assert not shown(screen.nexus_button)

    folder = make_wtg(tmp_path / "WTG-01", FULL)
    screen.load_folder(folder)
    app.tasks.pump()
    assert screen.method_var.get() == "standard"
    assert not shown(screen.warnings_label) and not shown(screen.id_pick_button)
    ready_to_continue(app, screen)
    assert screen.continue_button.cget("text") == "Continuar al marcado"
    screen.continue_button.invoke()
    app.tasks.pump()
    assert isinstance(app.current, MarkingScreen)
    assert isinstance(app.state.marks, MarkingState)
    assert app.state.method == "standard" and app.state.single_stop is None


def test_folder_with_sidecar_switches_to_single_stop(app, tmp_path):
    folder = ss_folder(tmp_path)
    assert (folder / SIDECAR).is_file()
    screen = import_folder(app, folder)
    assert screen.method_var.get() == "single_stop"
    assert shown(screen.nexus_button)
    assert screen.nexus_button.cget("text") == "Importar de Nexus App…"
    assert screen.inspection is not None and screen.inspection.folder == folder
    assert screen.length_entry.get() == "82"  # longitud de la inspección
    assert screen.continue_button.cget("text") == "Continuar al procesamiento"


def test_folder_with_nexus_result_json_switches_to_single_stop(app, tmp_path):
    folder = make_wtg(tmp_path / "WTG-01", FULL)
    write(folder, "vuelo1.json", flight_json(1, "100_F1", [("A", "LE", 2)], 1, turbine="WTG-01"))
    screen = import_folder(app, folder)
    assert screen.method_var.get() == "single_stop"


def test_raw_result_json_folder_points_to_the_nexus_import(app, tmp_path):
    folder = make_wtg(tmp_path / "WTG-01", FULL)
    write(folder, "vuelo1.json", flight_json(1, "100_F1", [("A", "LE", 2)], 1, turbine="WTG-01"))
    screen = import_folder(app, folder)
    text = screen.status_label.cget("text")
    assert "Importar de Nexus App" in text and "No se encontró el Excel" not in text


def test_single_stop_continue_keeps_the_source_in_the_state(app, tmp_path):
    screen = import_folder(app, ss_folder(tmp_path))
    ready_to_continue(app, screen)
    screen.continue_button.invoke()
    assert app.state.source == SOURCE_NEXUS


def test_excel_folder_never_switches_to_single_stop(app, tmp_path):
    folder = make_folder(tmp_path, _tilted("A") + _vertical("B") + _tilted("C"))
    screen = import_folder(app, folder)
    assert screen.method_var.get() == "standard"
    assert screen.inspection is None


# --- Continuar en Single Stop -----------------------------------------------------------------

def test_single_stop_continue_goes_to_processing_without_marks(app, tmp_path):
    folder = ss_folder(tmp_path)
    screen = import_folder(app, folder)
    confirm(app, screen)
    assert screen.continue_button.instate(["!disabled"])
    screen.continue_button.invoke()
    app.tasks.pump()
    assert isinstance(app.current, ProcessingScreen) and app.state.marks is None and app.state.method == "single_stop"
    assert app.state.single_stop is not None and app.state.single_stop.folder == folder
    assert app.state.wtg.path == folder and app.state.blade_length_m == 82.0
    assert (app.state.asset.id, app.state.turbine_name) == ("a1", "WTG-01")


def test_single_stop_still_needs_machine_and_length(app, tmp_path):
    screen = import_folder(app, ss_folder(tmp_path, blade_length=None))
    assert screen.method_var.get() == "single_stop" and screen.inspection is not None
    assert screen.length_entry.get() == ""
    confirm(app, screen)
    assert screen.continue_button.instate(["disabled"])  # falta la longitud
    ready_to_continue(app, screen, "61,5")
    assert screen.continue_button.instate(["!disabled"])


def test_single_stop_without_id_photo_blocks_continue(app, tmp_path):
    folder = ss_folder(tmp_path, with_id=False)
    screen = import_folder(app, folder)
    ready_to_continue(app, screen)
    assert screen.continue_button.instate(["disabled"])
    assert "Falta la foto de identificación" in screen.id_label.cget("text")
    assert shown(screen.id_pick_button)
    assert screen.id_pick_button.cget("text") == "Elegir foto de identificación…"
    screen.continue_button.invoke()
    app.tasks.pump()
    assert isinstance(app.current, ImportScreen)


def test_choosing_id_photo_enables_continue(app, tmp_path, monkeypatch):
    folder = ss_folder(tmp_path, with_id=False)
    photo = tmp_path / "suelta" / "DJI_0099_ID.JPG"
    photo.parent.mkdir()
    Image.new("RGB", (64, 48), (200, 200, 200)).save(photo, "JPEG")
    asked = {}

    def ask(**kw):
        asked.update(kw)
        return str(photo)

    monkeypatch.setattr(import_module.filedialog, "askopenfilename", ask)
    screen = import_folder(app, folder)
    screen.id_pick_button.invoke()
    app.tasks.pump()
    assert any("jpg" in pattern.lower() for _label, pattern in asked["filetypes"])
    assert has_id_photo(folder)
    assert not shown(screen.id_pick_button)
    assert "DJI_0099_ID.JPG" in screen.id_label.cget("text")
    ready_to_continue(app, screen)
    assert screen.continue_button.instate(["!disabled"])


def test_cancelling_id_photo_dialog_changes_nothing(app, tmp_path, monkeypatch):
    folder = ss_folder(tmp_path, with_id=False)
    monkeypatch.setattr(import_module.filedialog, "askopenfilename", lambda **_k: "")
    screen = import_folder(app, folder)
    screen.id_pick_button.invoke()
    app.tasks.pump()
    assert not has_id_photo(folder) and shown(screen.id_pick_button)


def test_standard_folder_opened_as_single_stop_shows_the_standard_message(app, tmp_path):
    folder = make_folder(tmp_path, _vertical("A") + _vertical("B") + _vertical("C"))
    screen = import_folder(app, folder)
    assert screen.method_var.get() == "standard"  # el Excel no cambia el método
    screen.single_stop_radio.invoke()             # el técnico lo cambia: se vuelve a leer la carpeta
    app.tasks.pump()
    assert screen.method_var.get() == "single_stop"
    status = screen.status_label.cget("text")
    assert "parece una inspección Standard" in status
    assert str(screen.status_label.cget("foreground")) == import_module.TOKENS["critical"]
    ready_to_continue(app, screen)
    assert screen.continue_button.instate(["disabled"])

    screen.standard_radio.invoke()  # de vuelta a Standard: sin el mensaje
    app.tasks.pump()
    assert "parece una inspección Standard" not in screen.status_label.cget("text")
    assert screen.method_var.get() == "standard"


def test_switching_back_to_standard_on_a_sidecar_folder_stays_standard(app, tmp_path):
    screen = import_folder(app, ss_folder(tmp_path))
    screen.standard_radio.invoke()
    app.tasks.pump()
    assert screen.method_var.get() == "standard" and screen.inspection is None
    assert not shown(screen.nexus_button)


def test_inspection_warnings_are_listed(app, tmp_path):
    warnings = [f"Aviso número {n}." for n in range(1, 8)]
    screen = import_folder(app, ss_folder(tmp_path, warnings=warnings))
    assert shown(screen.warnings_label)
    text = screen.warnings_label.cget("text")
    for n in range(1, 6):
        assert f"Aviso número {n}." in text
    assert "Aviso número 6." not in text and "Aviso número 7." not in text
    assert "y 2 más" in text


def test_no_warnings_hides_the_list(app, tmp_path):
    screen = import_folder(app, ss_folder(tmp_path))
    assert not shown(screen.warnings_label)


# --- Importar de Nexus App --------------------------------------------------------------------

def _card(tmp_path, seqs, name="100_F1"):
    d = tmp_path / "DCIM" / name
    d.mkdir(parents=True)
    for n in seqs:
        Image.new("RGB", (64, 48), (40, 90, 160)).save(d / f"DJI_20261215101500_{n:04d}_V.JPG", "JPEG")
    return d


def _fake_exif(paths, exiftool, cancel=None):
    out = {}
    for p in paths:
        n = int(p.stem.split("_")[2])
        out[p] = {"UTCAtExposure": (T0 + timedelta(seconds=n)).strftime("%Y:%m:%d %H:%M:%SZ")}
    return out


def _answers(monkeypatch, name, values):
    queue = list(values)
    monkeypatch.setattr(nexus_import.filedialog, name, lambda **_k: queue.pop(0))


def test_nexus_dialog_organizes_and_loads_the_turbine_folder(app, monkeypatch, tmp_path):
    faces = [(b, f, 2) for b in ("A", "B", "C") for f in ("LE", "TE", "PS", "SS")]
    card = _card(tmp_path, range(1, 25))
    Image.new("RGB", (64, 48), (220, 220, 220)).save(card / "DJI_20261215101400_0000_ID.JPG", "JPEG")
    data = flight_json(1, "100_F1", faces, 1, turbine="WTG-01")
    data["idPhoto"] = {"expectedFileName": "DJI_20261215101400_0000_ID", "folder": "100_F1"}
    write(card, "resultado.json", data)  # junto a las fotos: se añade solo
    dest = tmp_path / "PC"
    dest.mkdir()
    monkeypatch.setattr(nexus_import, "read_exif_batch", _fake_exif)
    monkeypatch.setattr(nexus_import, "resolve_exiftool", lambda: Path("exiftool"))
    _answers(monkeypatch, "askdirectory", [str(card), str(dest)])

    screen = app.show(ImportScreen)
    screen.single_stop_radio.invoke()
    screen.nexus_button.invoke()
    dialog = screen.nexus_dialog
    assert isinstance(dialog, nexus_import.NexusImportDialog)
    assert dialog.import_button.instate(["disabled"])
    dialog.add_folder_button.invoke()
    assert dialog.card_folders == [card]
    assert dialog.json_paths == [card / "resultado.json"]
    dialog.dest_button.invoke()
    assert dialog.dest == dest
    assert dialog.import_button.instate(["!disabled"])
    dialog.import_button.invoke()
    app.tasks.pump()

    turbine = dest / "WTG-01"
    assert not dialog.winfo_exists() and screen.nexus_dialog is None
    assert (turbine / SIDECAR).is_file() and has_id_photo(turbine)
    assert screen.wtg is not None and screen.wtg.path == turbine
    assert screen.method_var.get() == "single_stop"
    assert screen.inspection is not None and len(screen.inspection.shots) == 24
    assert screen.length_entry.get() == "82"
    confirm(app, screen)
    assert screen.continue_button.instate(["!disabled"])


def test_nexus_dialog_adds_result_files_by_hand(app, monkeypatch, tmp_path):
    card = _card(tmp_path, range(1, 3))
    j = write(tmp_path, "suelto.json", flight_json(1, "100_F1", [("A", "LE", 2)], 1))
    _answers(monkeypatch, "askdirectory", [str(card)])
    monkeypatch.setattr(nexus_import.filedialog, "askopenfilenames", lambda **_k: (str(j), str(j)))
    screen = app.show(ImportScreen)
    screen.single_stop_radio.invoke()
    screen.nexus_button.invoke()
    dialog = screen.nexus_dialog
    dialog.add_folder_button.invoke()
    assert dialog.json_paths == []
    dialog.add_json_button.invoke()
    assert dialog.json_paths == [j]  # sin repetir
    dialog.cancel_button.invoke()     # sin importación en curso: cierra
    assert not dialog.winfo_exists() and screen.nexus_dialog is None


def test_nexus_dialog_shows_source_errors(monkeypatch, app, tmp_path):
    card = _card(tmp_path, range(1, 5))
    write(card, "t01.json", flight_json(1, "100_F1", [("A", "LE", 2)], 1, turbine="T01"))
    write(card, "t02.json", flight_json(2, "100_F1", [("A", "TE", 2)], 3, turbine="T02"))
    dest = tmp_path / "PC"
    dest.mkdir()
    monkeypatch.setattr(nexus_import, "read_exif_batch", _fake_exif)
    monkeypatch.setattr(nexus_import, "resolve_exiftool", lambda: Path("exiftool"))
    _answers(monkeypatch, "askdirectory", [str(card), str(dest)])
    loaded = []
    screen = app.show(ImportScreen)
    screen.single_stop_radio.invoke()
    monkeypatch.setattr(screen, "load_folder", lambda path, **_k: loaded.append(path))
    screen.nexus_button.invoke()
    dialog = screen.nexus_dialog
    dialog.add_folder_button.invoke()
    assert len(dialog.json_paths) == 2
    dialog.dest_button.invoke()
    dialog.import_button.invoke()
    app.tasks.pump()

    assert dialog.winfo_exists()
    message = dialog.status_label.cget("text")
    assert "turbinas distintas" in message and "t01.json" in message and "t02.json" in message
    assert str(dialog.status_label.cget("foreground")) == nexus_import.TOKENS["critical"]
    assert dialog.import_button.instate(["!disabled"])  # se puede corregir y reintentar
    assert loaded == [] and not os.listdir(dest)
    dialog.cancel_button.invoke()


def test_nexus_dialog_without_exiftool_explains(monkeypatch, app, tmp_path):
    card = _card(tmp_path, range(1, 3))
    write(card, "r.json", flight_json(1, "100_F1", [("A", "LE", 2)], 1))
    dest = tmp_path / "PC"
    dest.mkdir()
    monkeypatch.setattr(nexus_import, "resolve_exiftool", lambda: None)
    _answers(monkeypatch, "askdirectory", [str(card), str(dest)])
    screen = app.show(ImportScreen)
    screen.single_stop_radio.invoke()
    screen.nexus_button.invoke()
    dialog = screen.nexus_dialog
    dialog.add_folder_button.invoke()
    dialog.dest_button.invoke()
    dialog.import_button.invoke()
    app.tasks.pump()
    assert "exiftool" in dialog.status_label.cget("text") and dialog.winfo_exists()
    dialog.cancel_button.invoke()


def test_new_texts_have_no_banned_words():
    for module in (import_module, nexus_import):
        text = Path(module.__file__).read_text(encoding="utf-8").lower()
        for banned in ("hermes", "vind", "vnd"):
            assert banned not in text
