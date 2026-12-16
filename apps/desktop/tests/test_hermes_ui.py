"""Pantallas del módulo Hermes: humo con la raíz Tk oculta y un cliente HTTP doble."""
from pathlib import Path

from nexus_desktop.advanced import gate as g
from nexus_desktop.hermes import plan as planmod
from nexus_desktop.hermes.client import HermesClient
from nexus_desktop.hermes.logsink import UploadLog
from nexus_desktop.ui.screens import hermes_upload as hu
from nexus_desktop.ui.screens.advanced_gate import AdvancedGateScreen
from nexus_desktop.ui.screens.hermes_login import HermesLoginScreen
from nexus_desktop.ui.screens.hermes_upload import HermesUploadScreen
from nexus_desktop.ui.screens.start import StartScreen
from nexus_desktop.ui.widgets import LogPanel
from tests.test_advanced_gate import EMAIL, PARAMS, PASSWORD
from tests.test_hermes_client import FakeHttp, Resp, token_resp
from tests.test_hermes_core import good_meta, make_wtg


def setup_app(app, routes=None):
    app.advanced.gate = g.Gate(PARAMS)
    http = FakeHttp({"connect/token": [token_resp()], "/sequences$": [Resp(200)], "/images/": [Resp(200)],
                     "/complete": [Resp(200)], **(routes or {})})
    app.hermes = HermesClient(http=http, sleep=lambda s: None)
    return http


def test_start_has_discreet_advanced_button_and_gate_flow(ui_app):
    setup_app(ui_app)
    start = ui_app.show(StartScreen)
    assert str(start.advanced_button.cget("text")).endswith("Ajustes avanzados")
    start.advanced_button.invoke()
    gate = ui_app.current
    assert isinstance(gate, AdvancedGateScreen) and gate.password_entry.cget("show") == "*"
    gate.user_entry.insert(0, EMAIL)
    gate.password_entry.insert(0, "mala")
    gate.submit()
    ui_app.tasks.pump()
    assert gate.error_label.cget("text") == g.INVALID_MESSAGE and gate.password_entry.get() == ""
    gate.password_entry.insert(0, PASSWORD)
    gate.submit()
    ui_app.tasks.pump()
    assert isinstance(ui_app.current, HermesLoginScreen) and ui_app.advanced.unlocked


def test_hermes_screens_require_gate(ui_app):
    setup_app(ui_app)
    ui_app.show_hermes_login()
    assert isinstance(ui_app.current, AdvancedGateScreen)
    ui_app.show_hermes_upload()
    assert isinstance(ui_app.current, AdvancedGateScreen)


def test_login_enter_submits_and_going_home_locks(ui_app, monkeypatch, tmp_path):
    http = setup_app(ui_app)
    monkeypatch.setattr(hu, "resolve_exiftool", lambda: Path("exiftool"))
    ui_app.advanced.unlock()
    screen = ui_app.show(HermesLoginScreen)
    assert screen.password_entry.cget("show") == "*"
    screen.email_entry.insert(0, "u@hermes.test")
    screen.password_entry.insert(0, "p-hermes-1")
    ui_app.deiconify()  # Tk solo entrega teclas a ventanas visibles
    try:
        ui_app.update()
        screen.password_entry.focus_force()
        ui_app.update()
        screen.password_entry.event_generate("<Return>")
        ui_app.tasks.pump()
    finally:
        ui_app.withdraw()
    assert isinstance(ui_app.current, HermesUploadScreen) and ui_app.hermes.logged_in
    from nexus_desktop.hermes import prefs
    assert prefs.load_email() == ""  # no se marcó «recordar»
    ui_app.show(StartScreen)
    assert not ui_app.advanced.unlocked and not ui_app.hermes.logged_in


def test_remember_email_saves_only_email(ui_app):
    setup_app(ui_app)
    ui_app.advanced.unlock()
    screen = ui_app.show(HermesLoginScreen)
    screen.remember_check.state(["selected"])
    screen.email_entry.insert(0, "u@hermes.test")
    screen.password_entry.insert(0, "p-hermes-1")
    screen.submit()
    ui_app.tasks.pump()
    from nexus_desktop import config
    saved = (config.data_dir() / "hermes.json").read_text(encoding="utf-8")
    assert "u@hermes.test" in saved and "p-hermes-1" not in saved and "TOKEN" not in saved


def test_login_failure_shows_message(ui_app):
    setup_app(ui_app, {"connect/token": [Resp(400, '{"error":"invalid_grant"}')]})
    ui_app.advanced.unlock()
    screen = ui_app.show(HermesLoginScreen)
    screen.email_entry.insert(0, "u@hermes.test")
    screen.password_entry.insert(0, "mala-clave")
    screen.submit()
    ui_app.tasks.pump()
    assert isinstance(ui_app.current, HermesLoginScreen)
    assert "no aceptó" in screen.status_label.cget("text") and screen.password_entry.get() == ""


def open_upload(ui_app, tmp_path, monkeypatch, meta=None):
    http = setup_app(ui_app)
    ui_app.advanced.unlock()
    ui_app.hermes.login("u@hermes.test", "p-hermes-1")
    monkeypatch.setattr(hu, "resolve_exiftool", lambda: Path("exiftool"))
    wtg = make_wtg(tmp_path / "WTG 25")
    monkeypatch.setattr(planmod, "build_sequences_with_excel", lambda w, e, t, i: (
        [planmod.SequencePlan(b, f, list(w.blades[b][f]), planmod.tel.from_exif(meta or good_meta()))
         for b in w.blades for f in w.blades[b]], list(w.missing), [("info", "nota de prueba")]))
    screen = ui_app.show(HermesUploadScreen)
    screen._load_folder(wtg.path)
    ui_app.tasks.pump()
    screen.standard_radio.invoke()  # carpeta nunca procesada: el técnico elige el método
    return http, screen


def test_upload_requires_valid_inspection_id_and_turbine(ui_app, tmp_path, monkeypatch):
    _, screen = open_upload(ui_app, tmp_path, monkeypatch)
    assert screen.id_entry.get() == ""  # sin valor por defecto
    assert screen.turbine_entry.get() == "WTG-25"  # propuesto desde la carpeta
    screen.preview()
    assert screen.plan is None and "ID de inspección" in screen.form_status.cget("text")
    screen.id_entry.insert(0, "abc")
    screen.preview()
    assert screen.plan is None
    screen.id_entry.delete(0, "end")
    screen.id_entry.insert(0, "496")
    screen.turbine_entry.delete(0, "end")
    screen.turbine_entry.insert(0, "A 14")
    screen.preview()
    assert screen.plan is None and "letras, dígitos" in screen.form_status.cget("text")


def test_preview_blocks_bad_distance_and_upload_runs(ui_app, tmp_path, monkeypatch):
    http, screen = open_upload(ui_app, tmp_path, monkeypatch, meta=good_meta(LRFTargetDistance=12))
    screen.id_entry.insert(0, "496")
    screen.preview()
    ui_app.tasks.pump()
    assert screen.plan is not None and all(s.blocked for s in screen.plan.sequences)
    assert screen.upload_button.instate(["disabled"])
    first = screen.tree.get_children()[0]
    assert "BLOQUEADA" in str(screen.tree.item(first, "values")[-1])
    screen.tree.selection_set(first)
    ui_app.update()
    screen.distance_entry.insert(0, "4.2")
    screen.apply_distance()
    screen.tree.selection_set(screen.tree.get_children()[1])
    ui_app.update()
    screen.substitute_check.state(["selected"])
    screen.toggle_substitute()
    assert not any(s.blocked for s in screen.plan.sequences)
    monkeypatch.setattr(hu.messagebox, "askokcancel", lambda *a, **k: True)
    screen.start_upload()
    ui_app.tasks.pump()
    assert not screen.running and screen.last_report.ok_images == 6 and not screen.last_report.completed  # faltan lados: no se completa solo
    assert len(screen.last_report.skipped) == 10 and screen.complete_now_button.winfo_manager()
    log_text = ui_app.hermes_log().text()
    assert "sustituida por 4.5" in log_text and "p-hermes-1" not in log_text


def test_log_panel_filter_copy_and_save(ui_app, tmp_path):
    log = UploadLog(directory=tmp_path / "logs")
    for level in ("info", "success", "warning", "error"):
        log.add(level, f"mensaje {level}")
    panel = LogPanel(ui_app.body, log)
    panel.poll()
    assert "mensaje error" in panel.text.get("1.0", "end")
    panel.filter_combo.set("Solo errores")
    panel.render_all()
    shown = panel.text.get("1.0", "end")
    assert "mensaje error" in shown and "mensaje info" not in shown
    panel.copy()
    assert "mensaje error" in panel.clipboard_get() and "mensaje info" not in panel.clipboard_get()
    out = tmp_path / "salida.log"
    panel.save(ask=lambda **k: str(out))
    assert "mensaje error" in out.read_text(encoding="utf-8")
    assert log.path.exists() and "ERROR" in log.path.read_text(encoding="utf-8")
    panel.destroy()


def test_complete_anyway_confirms_with_counts_logs_and_survives_cancelled_event(ui_app, tmp_path, monkeypatch):
    import threading
    http, screen = open_upload(ui_app, tmp_path, monkeypatch)
    screen.id_entry.insert(0, "496")
    screen.preview()
    ui_app.tasks.pump()
    monkeypatch.setattr(hu.messagebox, "askokcancel", lambda *a, **k: True)
    ui_app.hermes.cancel = threading.Event()
    ui_app.hermes.cancel.set()  # quedó activado por una cancelación anterior
    screen.start_upload()
    ui_app.tasks.pump()
    assert not screen.last_report.completed
    asked = []
    monkeypatch.setattr(hu.messagebox, "askyesno", lambda title, msg, **k: asked.append(msg) or True)
    screen.complete_anyway()
    ui_app.tasks.pump()
    assert asked and "imagen(es) sin subir" in asked[0] and "10 lado(s) sin fotos" in asked[0]
    assert any(u.endswith("/complete") for m, u, k in http.calls)
    assert "CON FALLOS" in ui_app.hermes_log().text()


def test_preview_warns_when_sequence_depends_on_substituted_distances(ui_app, tmp_path, monkeypatch):
    _, screen = open_upload(ui_app, tmp_path, monkeypatch)
    screen.id_entry.insert(0, "496")
    screen.preview()
    ui_app.tasks.pump()
    seq = screen.plan.sequences[0]
    seq.substituted_count = 2
    screen._fill_tree()
    first = screen.tree.get_children()[0]
    assert "2 distancia(s) sustituida(s), no medidas" in str(screen.tree.item(first, "values")[-1])
    screen.tree.selection_set(first)
    ui_app.update()
    assert "NO son mediciones reales" in screen.detail_label.cget("text")


def test_preview_with_locked_excel_offers_retry_then_succeeds(ui_app, tmp_path, monkeypatch):
    from nexus_desktop.hermes.excel import ExcelWriteError
    http, screen = open_upload(ui_app, tmp_path, monkeypatch)
    good = planmod.build_sequences_with_excel
    calls = []

    def flaky(w, e, t, i):
        calls.append(i)
        if len(calls) == 1:
            raise ExcelWriteError("No se pudo escribir X (abierto). Si el archivo está abierto en Excel, ciérralo")
        return good(w, e, t, i)

    monkeypatch.setattr(planmod, "build_sequences_with_excel", flaky)
    asked = []
    monkeypatch.setattr(hu.messagebox, "askretrycancel", lambda title, msg, **k: asked.append(msg) or True)
    screen.id_entry.insert(0, "496")
    screen.preview()
    ui_app.tasks.pump()
    ui_app.tasks.pump()
    assert asked and "Excel" in asked[0] and len(calls) == 2 and screen.plan is not None


def test_manual_distance_is_written_to_excel_before_upload(ui_app, tmp_path, monkeypatch):
    from nexus_desktop.hermes import excel as xl
    http, screen = open_upload(ui_app, tmp_path, monkeypatch, meta=good_meta(LRFTargetDistance=12))
    path = screen.wtg.path / xl.excel_name("WTG-25")
    xl.generate(screen.wtg, Path("x"), "WTG-25", "", shield=False,
                reader=lambda paths, exe, cancel=None: {p: good_meta(LRFTargetDistance=12) for p in paths})
    screen.id_entry.insert(0, "496")
    screen.preview()
    ui_app.tasks.pump()
    for seq in screen.plan.sequences:
        seq.distance_override = 4.2
    screen._sync_excel(screen.plan, screen.wtg.path)
    assert {r[12] for r in xl.read_rows(path)} == {4.2}
