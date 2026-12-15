"""Single Stop sin marcado: procesar, resultados (volver a unir una cara) y verificación."""
from __future__ import annotations

import json
import threading
from pathlib import Path

import pytest
from PIL import Image

from nexus_desktop.domain.marking import Mark, MarkingState
from nexus_desktop.domain.wtg_folder import scan_wtg
from nexus_desktop.hermes import excel as excel_module
from nexus_desktop.singlestop import reconstruct as rc
from nexus_desktop.singlestop.excel_source import SourceError
from nexus_desktop.singlestop.model import METHOD_SINGLE_STOP, METHOD_STANDARD, SOURCE_EXCEL, SOURCE_NEXUS
from nexus_desktop.storage import ready
from nexus_desktop.ui.screens import exclude_photos as exclude_module
from nexus_desktop.ui.screens import processing as processing_module
from nexus_desktop.ui.screens import results as results_module
from nexus_desktop.ui.screens import verification as verification_module
from nexus_desktop.ui.screens.exclude_photos import ExcludePhotosDialog
from nexus_desktop.ui.screens.import_ import ImportScreen
from nexus_desktop.ui.screens.processing import ProcessingScreen
from nexus_desktop.ui.screens.results import ResultsScreen
from nexus_desktop.ui.screens.start import StartScreen
from nexus_desktop.ui.screens.verification import VerificationScreen
from nexus_desktop.ui.theme import TOKENS
from tests.test_singlestop_reconstruct import EXIFTOOL, L, fake_exif, inspection, make_face
from tests.test_ui_import import ASSETS, PROJECT, cache_project

TURBINE = "WTG-01"


def real_reconstruct(insp, out, **kw):
    """La reconstrucción Single Stop real, con el EXIF falso de sus pruebas."""
    return rc.reconstruct_single_stop(insp, L, None, EXIFTOOL, out, lambda *_: None, threading.Event(),
                                      exif_reader=fake_exif(), **kw)


def ss_inspection(root: Path, source=SOURCE_NEXUS):
    """Carpeta de la turbina con fotos reales de A/LE y A/PS (escena sintética) y foto de ID."""
    folder = root / TURBINE
    shots = make_face(folder, "A", "LE") + make_face(folder, "A", "PS", angle=20.0)
    id_dir = folder / "DJI_202612151000_001_ID"
    id_dir.mkdir(parents=True)
    Image.new("RGB", (64, 48), (200, 200, 200)).save(id_dir / "DJI_0001_V.JPG", "JPEG")
    return inspection(folder, shots, source=source)


@pytest.fixture
def app(ui_app, monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    cache_project()
    ui_app.state.project, ui_app.state.asset = PROJECT, ASSETS[0]
    for module in (processing_module, results_module):
        monkeypatch.setattr(module, "resolve_exiftool", lambda: EXIFTOOL)
        monkeypatch.setattr(module, "load_segmenter", lambda: (None, None))
    return ui_app


def single_stop_state(app, tmp_path, source=SOURCE_NEXUS, sections=True):
    insp = ss_inspection(tmp_path, source)
    state = app.state
    state.wtg = scan_wtg(insp.folder)
    state.marks = None
    state.method, state.single_stop = METHOD_SINGLE_STOP, insp
    state.blade_length_m, state.turbine_name = L, TURBINE
    if sections:
        state.sections = real_reconstruct(insp, insp.folder)
    return insp


class Spy:
    """Sustituto que registra la llamada; `result` puede ser una función de los argumentos."""

    def __init__(self, result=None, error=None):
        self.calls, self.result, self.error = [], result, error

    def __call__(self, *args, **kwargs):
        self.calls.append((args, kwargs))
        if self.error is not None:
            raise self.error
        return self.result(*args, **kwargs) if callable(self.result) else self.result


def must_not_run(*_a, **_k):
    raise AssertionError("no debía llamarse")


# --- Procesamiento ----------------------------------------------------------------------------

def test_processing_uses_single_stop_reconstruction(app, monkeypatch, tmp_path):
    insp = single_stop_state(app, tmp_path, sections=False)
    produced = real_reconstruct(insp, insp.folder)

    def fake(inspection_, length, segmenter, exiftool, out_dir, progress, cancel):
        progress("Procesando pala A, cara LE…", 0.5)
        return produced

    spy = Spy(fake)
    real_excel = excel_module.generate_single_stop
    excel = Spy(lambda *a, **k: real_excel(*a, reader=fake_exif(), **k))
    monkeypatch.setattr(processing_module, "reconstruct", must_not_run)
    monkeypatch.setattr(processing_module, "reconstruct_single_stop", spy)
    monkeypatch.setattr(processing_module.hermes_excel, "generate_safe", must_not_run)
    monkeypatch.setattr(processing_module.hermes_excel, "generate_single_stop", excel)
    screen = app.show(ProcessingScreen)
    app.tasks.pump()

    (args, kwargs), = spy.calls
    assert args[0] is insp and args[1] == L and args[2] is None and args[3] == EXIFTOOL
    assert args[4] == app.state.wtg.path and callable(args[5]) and isinstance(args[6], threading.Event)
    assert kwargs == {}
    (eargs, _), = excel.calls
    assert eargs[0] is insp and eargs[1] == EXIFTOOL and eargs[2] == TURBINE
    assert (insp.folder / excel_module.excel_name(TURBINE)).is_file()
    log = " | ".join(screen.log_lines)
    assert "Procesando pala A, cara LE" in log and "guardado" in log
    assert isinstance(app.current, ResultsScreen)
    assert app.state.sections == produced and app.state.method == METHOD_SINGLE_STOP


def test_processing_keeps_original_excel_for_excel_source(app, monkeypatch, tmp_path):
    insp = single_stop_state(app, tmp_path, source=SOURCE_EXCEL, sections=False)
    produced = real_reconstruct(insp, insp.folder)
    monkeypatch.setattr(processing_module, "reconstruct_single_stop", lambda *a, **k: produced)
    reader = Spy({})
    real = excel_module.generate_single_stop
    monkeypatch.setattr(processing_module.hermes_excel, "generate_single_stop",
                        lambda *a, **k: real(*a, reader=reader, **k))
    screen = app.show(ProcessingScreen)
    app.tasks.pump()
    assert "Se conserva el Excel original de la carpeta." in screen.log_lines
    assert reader.calls == []  # sin leer EXIF ni escribir
    assert not (insp.folder / excel_module.excel_name(TURBINE)).exists()
    assert isinstance(app.current, ResultsScreen)


def test_processing_single_stop_excel_failure_is_a_warning_not_a_failure(app, monkeypatch, tmp_path):
    insp = single_stop_state(app, tmp_path, sections=False)
    produced = real_reconstruct(insp, insp.folder)
    monkeypatch.setattr(processing_module, "reconstruct_single_stop", lambda *a, **k: produced)
    monkeypatch.setattr(processing_module.hermes_excel, "generate_single_stop",
                        Spy(error=excel_module.ExcelWriteError("No se pudo escribir X: ciérralo")))
    screen = app.show(ProcessingScreen)
    app.tasks.pump()
    assert "Aviso: No se pudo escribir X: ciérralo" in screen.log_lines
    assert isinstance(app.current, ResultsScreen) and app.state.sections == produced

    monkeypatch.setattr(processing_module.hermes_excel, "generate_single_stop", Spy(error=RuntimeError("roto")))
    screen = app.show(ProcessingScreen)
    app.tasks.pump()
    assert any(line.startswith("Aviso: No se pudo generar") and "roto" in line for line in screen.log_lines)
    assert isinstance(app.current, ResultsScreen)


def test_processing_excel_warnings_reach_the_log(app, monkeypatch, tmp_path):
    insp = single_stop_state(app, tmp_path, sections=False)
    produced = real_reconstruct(insp, insp.folder)
    monkeypatch.setattr(processing_module, "reconstruct_single_stop", lambda *a, **k: produced)
    result = excel_module.ExcelResult(insp.folder / "x.xlsx", [], ["Sin rumbo (se escribió 0): DJI_1"])
    monkeypatch.setattr(processing_module.hermes_excel, "generate_single_stop", Spy(result))
    screen = app.show(ProcessingScreen)
    app.tasks.pump()
    assert any(line.startswith("Aviso:") and "Sin rumbo" in line for line in screen.log_lines)


def test_processing_single_stop_without_inspection_does_not_run(app, monkeypatch, tmp_path):
    single_stop_state(app, tmp_path, sections=False)
    app.state.single_stop = None
    monkeypatch.setattr(processing_module, "reconstruct_single_stop", must_not_run)
    monkeypatch.setattr(processing_module, "reconstruct", must_not_run)
    screen = app.show(ProcessingScreen)
    app.tasks.pump()
    assert "vuelve a importar" in screen.status_label.cget("text")
    assert not screen.running


def test_processing_standard_still_calls_reconstruct(app, monkeypatch, tmp_path):
    from tests.test_ui_import import make_wtg
    from tests.test_ui_processing import FakeReconstruct, make_sections

    wtg = scan_wtg(make_wtg(tmp_path / "WTG P", {"A": {"LE": 3}}))
    marks = MarkingState(wtg.blades)
    marks.set_tip("A", "LE", 2, Mark(200, 40))
    marks.add_root_click("A", "LE", 0, Mark(40, 250))
    marks.add_root_click("A", "LE", 0, Mark(360, 250))
    app.state.wtg, app.state.marks, app.state.blade_length_m = wtg, marks, 40.0
    assert app.state.method == METHOD_STANDARD
    fake = FakeReconstruct(make_sections(app, tmp_path))
    safe = Spy((None, []))
    monkeypatch.setattr(processing_module, "reconstruct", fake)
    monkeypatch.setattr(processing_module, "reconstruct_single_stop", must_not_run)
    monkeypatch.setattr(processing_module.hermes_excel, "generate_safe", safe)
    monkeypatch.setattr(processing_module.hermes_excel, "generate_single_stop", must_not_run)
    screen = app.show(ProcessingScreen)
    assert screen.back_button.cget("text") == "Volver al marcado"
    app.tasks.pump()
    assert len(fake.calls) == 1 and fake.calls[0]["marks"] is marks and len(safe.calls) == 1
    assert isinstance(app.current, ResultsScreen)
    assert app.current.back_button.cget("text") == "Volver al marcado"
    assert app.current.fine_buttons == {} and app.current.exclude_buttons == {}  # sin controles nuevos


def test_back_from_processing_and_results_returns_to_import_in_single_stop(app, monkeypatch, tmp_path):
    insp = single_stop_state(app, tmp_path, sections=False)
    monkeypatch.setattr(processing_module, "reconstruct_single_stop", lambda *a, **k: [])
    monkeypatch.setattr(processing_module.hermes_excel, "generate_single_stop", lambda *a, **k: None)
    screen = app.show(ProcessingScreen)
    app.tasks.pump()
    assert app.current is screen  # sin tiras: se queda con el aviso
    assert "Volver a importar" in screen.back_button.cget("text")
    screen.back_button.invoke()
    app.tasks.pump()
    assert isinstance(app.current, ImportScreen)
    assert app.state.single_stop is insp and app.current.inspection is insp

    app.state.sections = real_reconstruct(insp, insp.folder)
    results = app.show(ResultsScreen)
    app.tasks.pump()
    assert "Volver a importar" in results.back_button.cget("text")
    results.back_button.invoke()
    app.tasks.pump()
    assert isinstance(app.current, ImportScreen) and app.current.inspection is insp


# --- Resultados: volver a unir una cara -------------------------------------------------------

def restitch_spy(insp):
    """Espía de `reconstruct_single_stop` en resultados que hace la unión real."""
    return Spy(lambda inspection_, length, segmenter, exiftool, out_dir, progress, cancel, **kw:
               real_reconstruct(inspection_, out_dir, **kw))


def show_results(app, blade="A") -> ResultsScreen:
    screen = app.show(ResultsScreen, blade=blade)
    app.tasks.pump()
    return screen


def test_single_stop_results_show_restitch_controls_under_each_strip(app, tmp_path):
    single_stop_state(app, tmp_path)
    screen = show_results(app)
    assert set(screen.fine_buttons) == set(screen.exclude_buttons) == {"LE", "TE", "PS", "SS"}
    assert screen.fine_buttons["LE"].cget("text") == "Unir sin ajuste fino"
    assert screen.exclude_buttons["LE"].cget("text") == "Excluir fotos…"
    assert screen.fine_buttons["LE"].instate(["!disabled"]) and screen.exclude_buttons["PS"].instate(["!disabled"])
    # cara sin fotos en la inspección: nada que volver a unir
    assert screen.fine_buttons["TE"].instate(["disabled"]) and screen.exclude_buttons["SS"].instate(["disabled"])


def test_restitch_without_fine_replaces_only_that_section(app, monkeypatch, tmp_path):
    insp = single_stop_state(app, tmp_path)
    before = list(app.state.sections)
    spy = restitch_spy(insp)
    monkeypatch.setattr(results_module, "reconstruct_single_stop", spy)
    screen = show_results(app)
    screen.fine_buttons["LE"].invoke()
    # mientras une: controles y navegación deshabilitados
    for button in (*screen.fine_buttons.values(), *screen.exclude_buttons.values(), screen.continue_button,
                   screen.review_button, screen.back_button, screen.cancel_button):
        assert button.instate(["disabled"])
    assert screen.running and "Uniendo de nuevo" in screen.restitch_label.cget("text")
    app.tasks.pump()

    (args, kwargs), = spy.calls
    assert args[0] is insp and args[1] == L and args[3] == EXIFTOOL and args[4] == app.state.wtg.path
    assert kwargs == {"fine": False, "only": ("A", "LE"), "excluded": frozenset()}
    after = app.state.sections
    assert [(s.blade, s.face) for s in after] == [("A", "LE"), ("A", "PS")]
    assert after[0] is not before[0] and after[1] is before[1]
    assert screen.sections[("A", "LE")] is after[0]
    assert not screen.running and screen.fine_buttons["LE"].instate(["!disabled"])
    assert screen.continue_button.instate(["!disabled"]) and screen.back_button.instate(["!disabled"])
    assert screen.fine_buttons["LE"].cget("text") == "Unir con ajuste fino"  # se puede volver atrás
    assert screen.fine_buttons["PS"].cget("text") == "Unir sin ajuste fino"
    assert "unida de nuevo" in screen.restitch_label.cget("text")
    assert screen.canvases["LE"].find_withtag("strip")
    # el resumen de la reconstrucción sigue a la tira nueva
    summary = json.loads((insp.folder / "WTG-01_reconstruction.json").read_text(encoding="utf-8"))
    assert [(s["blade"], s["face"]) for s in summary["sections"]] == [("A", "LE"), ("A", "PS")]
    assert summary["sections"][0]["calibration"] == after[0].calibration

    screen.fine_buttons["LE"].invoke()  # de nuevo con ajuste fino
    app.tasks.pump()
    assert spy.calls[-1][1]["fine"] is True
    assert screen.fine_buttons["LE"].cget("text") == "Unir sin ajuste fino"


def test_excluding_photos_restitches_with_excluded(app, monkeypatch, tmp_path):
    insp = single_stop_state(app, tmp_path)
    spy = restitch_spy(insp)
    monkeypatch.setattr(results_module, "reconstruct_single_stop", spy)
    screen = show_results(app)
    le = [s.path for s in insp.face("A", "LE")]
    screen.exclude_buttons["LE"].invoke()
    dialog = screen.exclude_dialog
    assert isinstance(dialog, ExcludePhotosDialog)
    assert list(dialog.checks) == le  # todas las fotos de la cara, en orden de captura
    assert all(not check.instate(["selected"]) for check in dialog.checks.values())
    dialog.checks[le[1]].invoke()
    dialog.checks[le[3]].invoke()
    assert dialog.accept_button.instate(["!disabled"])
    dialog.accept_button.invoke()
    assert not dialog.winfo_exists() and screen.exclude_dialog is None
    app.tasks.pump()

    (_args, kwargs), = spy.calls
    assert kwargs == {"fine": True, "only": ("A", "LE"), "excluded": frozenset({le[1], le[3]})}
    section = app.state.sections[0]
    assert (section.blade, section.face) == ("A", "LE")
    assert le[1].name not in section.chord["photos"] and len(section.chord["photos"]) == 4
    assert len(section.photos) == 6  # las excluidas se suben igual

    screen.fine_buttons["LE"].invoke()  # sin ajuste fino: conserva las excluidas
    app.tasks.pump()
    assert spy.calls[-1][1] == {"fine": False, "only": ("A", "LE"), "excluded": frozenset({le[1], le[3]})}

    screen.exclude_buttons["LE"].invoke()  # al reabrir se ven marcadas; y conserva «sin ajuste fino»
    dialog = screen.exclude_dialog
    assert {p for p, c in dialog.checks.items() if c.instate(["selected"])} == {le[1], le[3]}
    dialog.checks[le[3]].invoke()
    dialog.accept_button.invoke()
    app.tasks.pump()
    assert spy.calls[-1][1] == {"fine": False, "only": ("A", "LE"), "excluded": frozenset({le[1]})}


def test_exclusion_dialog_needs_two_photos_left(app, monkeypatch, tmp_path):
    insp = single_stop_state(app, tmp_path)
    spy = restitch_spy(insp)
    monkeypatch.setattr(results_module, "reconstruct_single_stop", spy)
    screen = show_results(app)
    le = [s.path for s in insp.face("A", "LE")]
    screen.exclude_buttons["LE"].invoke()
    dialog = screen.exclude_dialog
    for path in le[:5]:
        dialog.checks[path].invoke()
    assert dialog.accept_button.instate(["disabled"])
    assert "al menos 2 fotos" in dialog.status_label.cget("text")
    assert str(dialog.status_label.cget("foreground")) == TOKENS["critical"]
    dialog.accept_button.invoke()
    assert spy.calls == [] and dialog.winfo_exists()
    dialog.checks[le[0]].invoke()
    assert dialog.accept_button.instate(["!disabled"]) and dialog.status_label.cget("text") == ""
    dialog.cancel_button.invoke()  # cancelar no cambia nada
    assert not dialog.winfo_exists() and screen.exclude_dialog is None
    app.tasks.pump()
    assert spy.calls == []


def test_restitch_without_a_section_keeps_the_previous_one_and_says_why(app, monkeypatch, tmp_path):
    single_stop_state(app, tmp_path)
    before = list(app.state.sections)
    reason = "No se pudo unir A/LE: hacen falta al menos 2 fotos legibles en la tira y hay 1."

    def fake(inspection_, length, segmenter, exiftool, out_dir, progress, cancel, **kw):
        progress(reason, 1.0)
        progress("Sección A/LE sin tira.", 1.0)
        return []

    monkeypatch.setattr(results_module, "reconstruct_single_stop", fake)
    screen = show_results(app)
    screen.fine_buttons["LE"].invoke()
    app.tasks.pump()
    assert app.state.sections == before and app.state.sections[0] is before[0]
    text = screen.restitch_label.cget("text")
    assert "se conserva la tira anterior" in text and reason in text
    assert str(screen.restitch_label.cget("foreground")) == TOKENS["caution"]
    assert screen.fine_buttons["LE"].cget("text") == "Unir sin ajuste fino"  # la tira sigue con ajuste fino
    assert screen.fine_buttons["LE"].instate(["!disabled"])


@pytest.mark.parametrize("error, expected", [
    (SourceError("Ninguna foto de la carpeta coincide con las filas del Excel."),
     "Ninguna foto de la carpeta coincide con las filas del Excel."),
    (OSError("disco lleno"), "disco lleno"),
])
def test_restitch_error_is_shown_without_leaving(app, monkeypatch, tmp_path, error, expected):
    single_stop_state(app, tmp_path)
    before = list(app.state.sections)
    monkeypatch.setattr(results_module, "reconstruct_single_stop", Spy(error=error))
    screen = show_results(app)
    screen.fine_buttons["PS"].invoke()
    app.tasks.pump()
    assert app.current is screen and app.state.sections == before
    text = screen.restitch_label.cget("text")
    assert text.startswith("No se pudo unir de nuevo la pala A, cara PS") and expected in text
    assert "Traceback" not in text
    assert str(screen.restitch_label.cget("foreground")) == TOKENS["critical"]
    assert screen.fine_buttons["PS"].instate(["!disabled"]) and screen.continue_button.instate(["!disabled"])


def test_restitch_without_exiftool_explains(app, monkeypatch, tmp_path):
    single_stop_state(app, tmp_path)
    monkeypatch.setattr(results_module, "resolve_exiftool", lambda: None)
    monkeypatch.setattr(results_module, "reconstruct_single_stop", must_not_run)
    screen = show_results(app)
    screen.fine_buttons["LE"].invoke()
    app.tasks.pump()
    assert "exiftool" in screen.restitch_label.cget("text") and not screen.running


def test_face_options_survive_going_to_verification_and_back(app, monkeypatch, tmp_path):
    insp = single_stop_state(app, tmp_path)
    spy = restitch_spy(insp)
    monkeypatch.setattr(results_module, "reconstruct_single_stop", spy)
    screen = show_results(app)
    screen.fine_buttons["LE"].invoke()
    app.tasks.pump()
    screen.continue_button.invoke()
    app.tasks.pump()
    assert isinstance(app.current, VerificationScreen)
    app.current.back_button.invoke()
    app.tasks.pump()
    screen = app.current
    assert isinstance(screen, ResultsScreen)
    assert screen.fine_buttons["LE"].cget("text") == "Unir con ajuste fino"
    le = [s.path for s in insp.face("A", "LE")]
    screen.exclude_buttons["LE"].invoke()
    screen.exclude_dialog.checks[le[2]].invoke()
    screen.exclude_dialog.accept_button.invoke()
    app.tasks.pump()
    assert spy.calls[-1][1] == {"fine": False, "only": ("A", "LE"), "excluded": frozenset({le[2]})}


def test_reprocessing_resets_the_face_options(app, monkeypatch, tmp_path):
    insp = single_stop_state(app, tmp_path)
    spy = restitch_spy(insp)
    monkeypatch.setattr(results_module, "reconstruct_single_stop", spy)
    screen = show_results(app)
    screen.fine_buttons["LE"].invoke()
    app.tasks.pump()
    app.state.sections = real_reconstruct(insp, insp.folder)  # procesar de nuevo: tiras nuevas
    screen = show_results(app)
    assert screen.fine_buttons["LE"].cget("text") == "Unir sin ajuste fino"


def test_restitched_section_warnings_are_shown_under_the_strip(app, monkeypatch, tmp_path):
    insp = single_stop_state(app, tmp_path)
    warned = "Foto dudosa en A/LE: DJI_ALE_0002.JPG (a 4,2 m de su posición planificada)."

    def fake(inspection_, length, segmenter, exiftool, out_dir, progress, cancel, **kw):
        section = real_reconstruct(inspection_, out_dir, **kw)[0]
        section.warnings = [warned]
        return [section]

    monkeypatch.setattr(results_module, "reconstruct_single_stop", fake)
    screen = show_results(app)
    screen.fine_buttons["LE"].invoke()
    app.tasks.pump()
    assert warned in screen.info_labels["LE"].cget("text")
    assert str(screen.info_labels["LE"].cget("foreground")) == TOKENS["caution"]


# --- Verificación (sin cambios de código) -----------------------------------------------------

def test_verification_draws_photo_line_from_single_stop_chord(app, tmp_path):
    insp = single_stop_state(app, tmp_path)
    screen = app.show(VerificationScreen, blade="A")
    app.tasks.pump()
    le_shots = insp.face("A", "LE")
    section = app.state.sections[0]
    tree, canvas, fit = screen.trees["LE"], screen.canvases["LE"], screen.fits["LE"]
    rows = [tree.item(i, "values")[3] for i in tree.get_children()]
    assert rows == [s.path.name for s in le_shots[::-1]]  # LE se vuela de la raíz a la punta: punta arriba
    ys = []
    for item in tree.get_children():
        name = tree.item(item, "values")[3]
        tree.selection_set(item)
        app.update()
        line = canvas.coords(canvas.find_withtag("photo")[0])
        k = section.chord["photos"].index(name)
        row = section.chord["image_centers"][k]["center_y_global"] * section.chord["scale_to_strip"]
        assert line[1] == pytest.approx(row * fit.scale + fit.offset_y)
        ys.append(line[1])
    assert ys == sorted(ys)  # de la punta (arriba) a la raíz (abajo)
    ps_rows = [screen.trees["PS"].item(i, "values")[3] for i in screen.trees["PS"].get_children()]
    assert ps_rows == [s.path.name for s in insp.face("A", "PS")]  # PS ya va de la punta a la raíz


def test_verification_photo_excluded_from_the_strip_has_no_line(app, tmp_path):
    insp = single_stop_state(app, tmp_path)
    le = insp.face("A", "LE")
    app.state.sections[0] = real_reconstruct(insp, insp.folder, only=("A", "LE"),
                                             excluded=frozenset({le[2].path}))[0]
    screen = app.show(VerificationScreen, blade="A")
    app.tasks.pump()
    tree, canvas = screen.trees["LE"], screen.canvases["LE"]
    item = next(i for i in tree.get_children() if tree.item(i, "values")[3] == le[2].path.name)
    tree.selection_set(item)
    app.update()
    assert canvas.find_withtag("photo") == ()
    assert len(tree.get_children()) == 6  # sigue en la lista (se sube)


def test_saving_from_verification_writes_v3_with_method(app, tmp_path):
    insp = single_stop_state(app, tmp_path)
    screen = app.show(VerificationScreen)
    app.tasks.pump()
    screen.continue_button.invoke()
    app.tasks.pump()
    screen.add_workday_button.invoke()
    app.tasks.pump()
    assert isinstance(app.current, StartScreen)
    path = ready.ready_path(insp.folder)
    data = json.loads(path.read_text(encoding="utf-8"))
    assert data["version"] == 3 and data["method"] == METHOD_SINGLE_STOP and data["source"] == SOURCE_NEXUS
    assert [(s["blade"], s["face"]) for s in data["sections"]] == [("A", "LE"), ("A", "PS")]
    loaded = ready.load_ready(insp.folder)
    assert loaded.method == METHOD_SINGLE_STOP and loaded.source == SOURCE_NEXUS
    assert [s.calibration for s in loaded.sections] == [s["calibration"] for s in data["sections"]]


# --- Textos -----------------------------------------------------------------------------------

def test_new_texts_have_no_banned_words():
    for module in (results_module, verification_module, exclude_module):
        text = Path(module.__file__).read_text(encoding="utf-8").lower()
        for banned in ("hermes", "vind", "vnd"):
            assert banned not in text
