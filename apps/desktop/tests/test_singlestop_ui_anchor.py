"""Single Stop: colocar y confirmar la raíz y la punta sobre la tira (diálogo y verificación)."""
from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from nexus_desktop.domain.reconstruction import load_image
from nexus_desktop.domain.wtg_folder import scan_wtg
from nexus_desktop.singlestop import reconstruct as rc
from nexus_desktop.singlestop.tip_proposal import content_rows, propose_tip_row
from nexus_desktop.storage import ready
from nexus_desktop.ui.screens import anchor_dialog as anchor_module
from nexus_desktop.ui.screens import verification as verification_module
from nexus_desktop.ui.screens.anchor_dialog import AnchorDialog
from nexus_desktop.ui.screens.start import StartScreen
from nexus_desktop.ui.screens.verification import VerificationScreen
from nexus_desktop.ui.theme import TOKENS
from tests.test_singlestop_reconstruct import L
from tests.test_singlestop_ui_process import app, single_stop_state  # noqa: F401 (fixture)

pytestmark = pytest.mark.usefixtures("no_model")


@pytest.fixture
def no_model(monkeypatch):
    """Sin modelo de segmentación (como en una PC sin él): no se propone la punta."""
    calls = []

    def load():
        calls.append(1)
        return None, None

    monkeypatch.setattr(verification_module, "load_segmenter", load)
    return calls


def section_of(app, face="LE"):
    return next(s for s in app.state.sections if (s.blade, s.face) == ("A", face))


def click(dialog, line, row):
    """Clic en la imagen de `line` a la altura de la fila `row` de la tira."""
    top, _bottom = dialog.zones[line]
    canvas = dialog.canvases[line]
    dialog._click(line, SimpleNamespace(x=10, y=row - top - canvas.canvasy(0)))  # lienzo desplazado


def open_dialog(app, section, **kw):
    closed = []
    dialog = AnchorDialog(app, section.strip_path, section, L, on_close=closed.append, **kw)
    return dialog, closed


# --- Diálogo ----------------------------------------------------------------------------------

def test_dialog_starts_from_the_anchors_and_shows_both_ends(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = section_of(app)
    dialog, _closed = open_dialog(app, section)
    assert dialog.root_row == section.anchors["root_row_px"] and dialog.tip_row == section.anchors["tip_row_px"]
    for line, row in (("root", dialog.root_row), ("tip", dialog.tip_row)):
        top, bottom = dialog.zones[line]
        assert 0 <= top <= row < bottom <= section.height_px
        assert dialog.canvases[line].find_withtag(f"{line}_line")
    texts = [b.cget("text") for b in (dialog.confirm_both_button, dialog.confirm_root_button,
                                      dialog.confirm_tip_button, dialog.cancel_button)]
    assert texts == ["Confirmar raíz y punta", "Confirmar solo la raíz", "Confirmar solo la punta", "Cancelar"]
    dialog.cancel_button.invoke()


def test_line_in_the_black_padding_widens_the_zone_to_the_image(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = section_of(app)   # punta deducida en la fila 0, en el relleno negro sobre la primera foto
    first, _last = content_rows(load_image(section.strip_path))
    assert first > 0 and section.anchors["tip_row_px"] < first
    dialog, _closed = open_dialog(app, section)
    top, bottom = dialog.zones["tip"]
    assert top == 0 and bottom > first + 100
    canvas = dialog.canvases["tip"]
    assert canvas.canvasy(0) <= first - top <= canvas.canvasy(0) + anchor_module.CANVAS_H  # borde a la vista
    dialog.cancel_button.invoke()


def test_confirming_two_rows_returns_both(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = section_of(app)
    dialog, closed = open_dialog(app, section)
    click(dialog, "root", 2200)
    click(dialog, "tip", 40)
    dialog.confirm_both_button.invoke()
    assert closed == [(2200.0, 40.0)] and dialog.result == (2200.0, 40.0)
    assert not dialog.winfo_exists()


def test_confirming_only_the_root_or_the_tip(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = section_of(app)
    dialog, closed = open_dialog(app, section)
    click(dialog, "root", 2200)
    dialog.confirm_root_button.invoke()
    assert closed == [(2200.0, None)]
    dialog, closed = open_dialog(app, section)
    click(dialog, "tip", 900)
    dialog.confirm_tip_button.invoke()
    assert closed == [(None, 900.0)]


def test_opening_and_pressing_nothing_confirms_nothing(app, tmp_path):
    """Líneas estimadas con el vuelo: nadie las ha mirado, así que no se pueden confirmar."""
    single_stop_state(app, tmp_path)
    section = section_of(app)
    dialog, closed = open_dialog(app, section)
    assert dialog.root_row is not None and dialog.tip_row is not None
    for button in (dialog.confirm_both_button, dialog.confirm_root_button, dialog.confirm_tip_button):
        assert button.instate(["disabled"])
        button.invoke()
    assert closed == [] and dialog.winfo_exists()
    for line in ("root", "tip"):   # dibujadas discontinuas
        assert all(dialog.canvases[line].itemcget(i, "dash") for i in dialog.canvases[line].find_withtag(f"{line}_line"))
    dialog.cancel_button.invoke()


def test_placing_only_the_root_keeps_both_disabled(app, tmp_path):
    single_stop_state(app, tmp_path)
    dialog, closed = open_dialog(app, section_of(app))
    click(dialog, "root", 2200)
    assert dialog.confirm_root_button.instate(["!disabled"])
    assert dialog.confirm_both_button.instate(["disabled"]) and dialog.confirm_tip_button.instate(["disabled"])
    canvas = dialog.canvases["root"]
    assert not any(canvas.itemcget(i, "dash") for i in canvas.find_withtag("root_line"))   # colocada: continua
    dialog.cancel_button.invoke()


def test_line_in_the_padding_cannot_be_used_as_is(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = section_of(app)
    first, _last = content_rows(load_image(section.strip_path))
    assert section.anchors["tip_row_px"] < first   # la punta estimada cae en el relleno negro
    dialog, _closed = open_dialog(app, section)
    assert dialog.use_buttons["tip"].cget("text") == "Usar esta línea"
    assert dialog.use_buttons["tip"].instate(["disabled"])
    dialog.use_buttons["tip"].invoke()
    assert dialog.origins["tip"] == "estimated" and dialog.confirm_tip_button.instate(["disabled"])
    dialog.cancel_button.invoke()


def test_previously_confirmed_anchors_can_be_confirmed_without_a_click(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = section_of(app)
    anchors = dict(section.anchors, root_row_px=2250.0, tip_row_px=60.0, root_confirmed=True, tip_confirmed=True)
    dialog, closed = open_dialog(app, replace(section, anchors=anchors))
    for button in (dialog.confirm_both_button, dialog.confirm_root_button, dialog.confirm_tip_button):
        assert button.instate(["!disabled"])
    assert dialog.use_buttons["root"].instate(["disabled"])   # ya aceptadas
    dialog.confirm_both_button.invoke()
    assert closed == [(2250.0, 60.0)]


def test_cancel_or_closing_the_window_returns_none(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = section_of(app)
    dialog, closed = open_dialog(app, section)
    click(dialog, "root", 2100)
    dialog.cancel_button.invoke()
    assert closed == [None] and dialog.result is None and not dialog.winfo_exists()
    dialog, closed = open_dialog(app, section)
    dialog.tk.call(dialog.protocol("WM_DELETE_WINDOW"))  # la cruz de la ventana
    assert closed == [None]


def test_click_outside_the_strip_is_clamped_to_it(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = section_of(app)
    dialog, closed = open_dialog(app, section)
    dialog._click("root", SimpleNamespace(x=10, y=10 ** 6))
    dialog._click("tip", SimpleNamespace(x=10, y=-10 ** 6))
    assert 0 <= dialog.tip_row <= dialog.root_row <= section.height_px - 1
    assert dialog.root_row == min(dialog.zones["root"][1], section.height_px) - 1
    assert dialog.tip_row == dialog.zones["tip"][0]
    dialog.confirm_both_button.invoke()
    root, tip = closed[0]
    assert 0 <= tip <= root <= section.height_px - 1


def test_derived_line_outside_the_strip_is_not_shown(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = section_of(app)
    anchors = dict(section.anchors, tip_row_px=-500.0, root_confirmed=True)  # punta deducida, fuera
    dialog, closed = open_dialog(app, replace(section, anchors=anchors))
    assert dialog.tip_row is None and not dialog.canvases["tip"].find_withtag("tip_line")
    assert dialog.confirm_both_button.instate(["disabled"]) and dialog.confirm_tip_button.instate(["disabled"])
    assert dialog.confirm_root_button.instate(["!disabled"])
    click(dialog, "tip", 30)
    assert dialog.confirm_both_button.instate(["!disabled"])
    dialog.confirm_both_button.invoke()
    assert closed == [(section.anchors["root_row_px"], 30.0)]


def test_derived_line_inside_the_strip_is_shown_as_derived(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = section_of(app)
    anchors = dict(section.anchors, tip_row_px=900.0, root_confirmed=True)
    dialog, closed = open_dialog(app, replace(section, anchors=anchors))
    canvas = dialog.canvases["tip"]
    assert dialog.tip_row == 900.0 and canvas.find_withtag("tip_line")
    assert all(canvas.itemcget(i, "dash") for i in canvas.find_withtag("tip_line"))
    assert dialog.row_labels["tip"].cget("text") == "fila 900 · deducida de la otra línea"
    assert dialog.row_labels["root"].cget("text").endswith("· confirmada")
    # la raíz confirmada no hace confirmable la punta deducida
    assert dialog.confirm_root_button.instate(["!disabled"]) and dialog.confirm_both_button.instate(["disabled"])
    assert dialog.use_buttons["tip"].instate(["!disabled"])
    dialog.use_buttons["tip"].invoke()
    assert dialog.origins["tip"] == "placed" and dialog.confirm_both_button.instate(["!disabled"])
    assert not any(canvas.itemcget(i, "dash") for i in canvas.find_withtag("tip_line"))
    dialog.confirm_both_button.invoke()
    assert closed == [(section.anchors["root_row_px"], 900.0)]


class TipSegmenter:
    """Segmentador falso: la pala empieza en la fila 120 de la imagen que recibe."""

    def predict(self, img):
        mask = np.zeros(img.shape[:2], np.uint8)
        mask[120:, img.shape[1] // 3: 2 * img.shape[1] // 3] = 255
        return mask


def test_unconfirmed_tip_starts_from_the_model_proposal(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = section_of(app)
    proposed = propose_tip_row(load_image(section.strip_path), TipSegmenter(), tip_at_top=True)
    assert proposed is not None and proposed != section.anchors["tip_row_px"]
    dialog, closed = open_dialog(app, section, segmenter=TipSegmenter())
    assert dialog.tip_row == proposed and dialog.root_row == section.anchors["root_row_px"]
    assert "propuesta por el modelo" in dialog.row_labels["tip"].cget("text")
    assert dialog.confirm_tip_button.instate(["disabled"])   # propuesta: aún no aceptada
    dialog.use_buttons["tip"].invoke()
    assert dialog.confirm_tip_button.instate(["!disabled"]) and dialog.confirm_both_button.instate(["disabled"])
    dialog.confirm_tip_button.invoke()
    assert closed == [(None, proposed)]
    confirmed = dict(section.anchors, tip_confirmed=True)  # confirmada: la propuesta no la cambia
    dialog, _closed = open_dialog(app, replace(section, anchors=confirmed), segmenter=TipSegmenter())
    assert dialog.tip_row == section.anchors["tip_row_px"]
    dialog.cancel_button.invoke()


def test_dialog_without_anchors_starts_from_the_calibration(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = replace(section_of(app), anchors=None)
    dialog, _closed = open_dialog(app, section)
    assert dialog.root_row == section.calibration["root_row_px"]
    assert dialog.tip_row == section.calibration["tip_row_px"]
    dialog.cancel_button.invoke()


def test_unreadable_strip_only_allows_cancel(app, tmp_path):
    single_stop_state(app, tmp_path)
    section = replace(section_of(app), strip_path=tmp_path / "no_existe.jpg")
    dialog, closed = open_dialog(app, section)
    for button in (dialog.confirm_both_button, dialog.confirm_root_button, dialog.confirm_tip_button):
        assert button.instate(["disabled"])
    assert "No se pudo abrir la tira" in dialog.status_label.cget("text")
    dialog.cancel_button.invoke()
    assert closed == [None]


# --- Verificación -----------------------------------------------------------------------------

def show_verification(app) -> VerificationScreen:
    screen = app.show(VerificationScreen, blade="A")
    app.tasks.pump()
    return screen


def adjust(app, screen, face="LE") -> AnchorDialog:
    screen.anchor_buttons[face].invoke()
    app.tasks.pump()  # el modelo se carga en segundo plano
    dialog = screen.anchor_dialog
    assert isinstance(dialog, AnchorDialog)
    return dialog


def test_single_stop_verification_has_an_adjust_button_per_face(app, tmp_path):
    single_stop_state(app, tmp_path)
    screen = show_verification(app)
    assert set(screen.anchor_buttons) == {"LE", "TE", "PS", "SS"}
    assert screen.anchor_buttons["LE"].cget("text") == "Ajustar raíz y punta…"
    assert screen.anchor_buttons["LE"].instate(["!disabled"]) and screen.anchor_buttons["PS"].instate(["!disabled"])
    assert screen.anchor_buttons["TE"].instate(["disabled"])  # sin tira
    assert "Radio estimado" in screen.info_labels["LE"].cget("text")


def test_confirming_root_and_tip_anchors_the_radius_and_is_saved(app, tmp_path, no_model):
    insp = single_stop_state(app, tmp_path)
    before = section_of(app)
    screen = show_verification(app)
    dialog = adjust(app, screen)
    assert dialog.confirm_both_button.instate(["disabled"])   # sin mirar las líneas no se confirma
    click(dialog, "root", 2250)
    click(dialog, "tip", 60)
    dialog.confirm_both_button.invoke()
    app.tasks.pump()
    after = section_of(app)
    assert after.radius_confidence == "high" and after.anchors["root_confirmed"] and after.anchors["tip_confirmed"]
    assert screen.sections[("A", "LE")] is after
    assert screen.anchor_dialog is None
    assert "Radio confirmado" in screen.info_labels["LE"].cget("text")
    assert before.radius_confidence == "low"  # la sección procesada no se toca
    assert len(no_model) == 1
    # el modelo se carga una vez por pantalla
    adjust(app, screen, "PS").cancel_button.invoke()
    assert len(no_model) == 1

    screen.continue_button.invoke()
    assert screen.finish_warning_label.cget("text") == "1 cara con radio estimado"
    screen.add_workday_button.invoke()
    app.tasks.pump()
    assert isinstance(app.current, StartScreen)
    data = json.loads(ready.ready_path(insp.folder).read_text(encoding="utf-8"))
    le = next(s for s in data["sections"] if s["face"] == "LE")
    ps = next(s for s in data["sections"] if s["face"] == "PS")
    assert le["radius_confidence"] == "high" and le["anchors"]["root_confirmed"] is True
    assert ps["radius_confidence"] == "low"


def test_finish_warns_about_estimated_faces_and_lets_continue(app, tmp_path):
    single_stop_state(app, tmp_path)
    screen = show_verification(app)
    screen.continue_button.invoke()
    assert screen.finish_warning_label.cget("text") == "2 caras con radio estimado"
    assert screen.upload_now_button.instate(["!disabled"]) and screen.add_workday_button.instate(["!disabled"])


def test_one_reference_and_repeated_adjustments_start_from_the_processed_section(app, tmp_path, monkeypatch):
    single_stop_state(app, tmp_path)
    original = section_of(app)
    received = []

    def spy(section, *args):
        received.append(section)
        return rc.reanchor(section, *args)

    monkeypatch.setattr(verification_module, "reanchor", spy)
    screen = show_verification(app)
    canvas = screen.canvases["LE"]
    assert canvas.find_withtag("tip_line") and canvas.find_withtag("root_line")
    dialog = adjust(app, screen)
    click(dialog, "root", 2200)
    dialog.confirm_root_button.invoke()
    app.tasks.pump()
    first = section_of(app)
    assert first.radius_confidence == "medium"
    assert "Radio con una referencia" in screen.info_labels["LE"].cget("text")
    assert first.calibration["tip_row_px"] < 0   # punta deducida fuera de la tira: no se dibuja
    assert canvas.find_withtag("root_line") and not canvas.find_withtag("tip_line")

    dialog = adjust(app, screen)
    assert dialog.root_row == 2200.0  # parte de lo confirmado
    click(dialog, "root", 2250)
    click(dialog, "tip", 60)
    dialog.confirm_both_button.invoke()
    expected = rc.reanchor(original, L, 2250.0, 60.0)
    second = section_of(app)
    assert [p.radius_m for p in second.photos] == pytest.approx([p.radius_m for p in expected.photos])
    assert second.calibration == expected.calibration and second.anchors == expected.anchors

    # volver a resultados y otra vez a verificación: sigue partiendo de la sección procesada
    screen.back_button.invoke()
    app.tasks.pump()
    screen = show_verification(app)
    dialog = adjust(app, screen)
    dialog.confirm_both_button.invoke()
    assert section_of(app).anchors == rc.reanchor(original, L, 2250.0, 60.0).anchors
    assert len(received) == 3 and all(section is original for section in received)


def test_inverted_rows_show_the_message_and_change_nothing(app, tmp_path):
    single_stop_state(app, tmp_path)
    before = section_of(app)
    screen = show_verification(app)
    dialog = adjust(app, screen)
    dialog.set_row("root", 10.0)   # punta por debajo de la raíz en una tira con punta arriba
    dialog.set_row("tip", 2200.0)
    dialog.confirm_both_button.invoke()
    assert section_of(app) is before and screen.sections[("A", "LE")] is before
    first, reason = screen.anchor_label.cget("text").split("\n")
    assert first == "La raíz y la punta no cuadran con la longitud de pala (82 m). Revísalas."
    assert reason == "La punta debe quedar más allá de la raíz."   # el motivo concreto de reanchor
    assert str(screen.anchor_label.cget("foreground")) == TOKENS["critical"]
    assert "Radio estimado" in screen.info_labels["LE"].cget("text")


def test_section_without_flight_axis_cannot_be_adjusted(app, tmp_path):
    """Archivo «lista para subir» de versión 3: sin eje por foto no hay con qué anclar; se sube estimado."""
    single_stop_state(app, tmp_path)
    old = section_of(app)
    app.state.sections[0] = replace(old, radius_confidence=None, anchors=None,
                                    photos=[replace(p, s_m=None, center_row_px=None) for p in old.photos])
    screen = show_verification(app)
    assert screen.anchor_buttons["LE"].instate(["disabled"])
    info = screen.info_labels["LE"].cget("text")
    assert "Radio estimado" in info
    assert "Sin datos del vuelo por foto en este archivo: no se pueden ajustar la raíz y la punta." in info
    assert "Sin datos del vuelo" not in screen.info_labels["PS"].cget("text")
    screen.continue_button.invoke()
    assert screen.finish_warning_label.cget("text") == "2 caras con radio estimado"


def test_standard_verification_has_no_anchor_controls(app, tmp_path):
    from tests.test_ui_import import make_wtg
    from tests.test_ui_processing import make_sections

    app.state.wtg = scan_wtg(make_wtg(tmp_path / "WTG P", {"A": {"LE": 3}}))
    app.state.blade_length_m = 40.0
    app.state.sections = make_sections(app, tmp_path)
    screen = show_verification(app)
    assert screen.anchor_buttons == {} and screen.anchor_label is None and screen.finish_warning_label is None
    assert "Radio" not in screen.info_labels["LE"].cget("text").split("\n")[-1]
    screen.continue_button.invoke()
    assert screen.finish_frame.winfo_manager() == "place"


def test_new_texts_have_no_banned_words():
    from nexus_desktop.singlestop import tip_proposal

    for module in (anchor_module, verification_module, tip_proposal):
        text = Path(module.__file__).read_text(encoding="utf-8").lower()
        for banned in ("hermes", "vind", "vnd"):
            assert banned not in text


def test_results_still_remember_how_an_anchored_face_was_stitched(app, tmp_path):
    from nexus_desktop.ui.screens import results as results_module
    from nexus_desktop.ui.screens.results import FaceOptions, ResultsScreen

    single_stop_state(app, tmp_path)
    results_module._restitched[("A", "LE")] = (section_of(app), FaceOptions(fine=False))
    screen = show_verification(app)
    dialog = adjust(app, screen)
    click(dialog, "root", 2250)
    click(dialog, "tip", 60)
    dialog.confirm_both_button.invoke()
    remembered, options = results_module._restitched[("A", "LE")]
    assert remembered is section_of(app) and options == FaceOptions(fine=False)
    results = app.show(ResultsScreen, blade="A")
    app.tasks.pump()
    assert results.fine_buttons["LE"].cget("text") == "Unir con ajuste fino"


def test_without_blade_length_the_face_says_why_it_cannot_be_adjusted(app, tmp_path):
    single_stop_state(app, tmp_path)
    app.state.blade_length_m = None
    screen = show_verification(app)
    assert screen.anchor_buttons["LE"].instate(["disabled"])
    assert "Sin longitud de pala: no se pueden ajustar la raíz y la punta." in screen.info_labels["LE"].cget("text")


def test_dialog_with_the_root_at_the_top_of_the_strip(app, tmp_path):
    """Tira con la raíz arriba (punta abajo): cada zona en su extremo y el clic de la raíz da su fila."""
    from PIL import Image

    single_stop_state(app, tmp_path)
    section = section_of(app)
    h = section.height_px
    flipped = tmp_path / "volteada.jpg"
    Image.open(section.strip_path).transpose(Image.FLIP_TOP_BOTTOM).save(flipped, "JPEG")
    anchors = {"root_row_px": float(h - 1 - section.anchors["root_row_px"]),
               "tip_row_px": float(h - 1 - section.anchors["tip_row_px"]),
               "root_confirmed": False, "tip_confirmed": False}
    calibration = dict(section.calibration, root_row_px=int(anchors["root_row_px"]),
                       tip_row_px=int(anchors["tip_row_px"]), root_at_top=True)
    flipped_section = replace(section, strip_path=flipped, anchors=anchors, calibration=calibration)
    dialog, closed = open_dialog(app, flipped_section)
    assert not dialog.tip_at_top
    root_top, root_bottom = dialog.zones["root"]
    tip_top, tip_bottom = dialog.zones["tip"]
    assert root_top == 0 and root_bottom < h / 2 and tip_bottom == h and tip_top > h / 2
    click(dialog, "root", 50)
    assert dialog.root_row == 50.0 and dialog.origins["root"] == "placed"
    dialog.confirm_root_button.invoke()
    assert closed == [(50.0, None)]
