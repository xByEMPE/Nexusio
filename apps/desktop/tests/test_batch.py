"""Jornada y «Subir todas» sin Tk: `outcome()` y `upload_all()` con un `upload_one` inyectado."""
from __future__ import annotations

import threading
from pathlib import Path

import pytest

from nexus_desktop.nexus import batch
from nexus_desktop.nexus.batch import MACHINE_GONE_TEXT, BatchResult, MachineGone, outcome, upload_all
from postgrest.exceptions import APIError

from nexus_desktop.domain.completeness import missing_text
from nexus_desktop.nexus.projects import (ASSET_NOT_IN_PROJECT_TEXT, CLOSED_TEXT, GENERIC_TEXT, LOCKED_TEXT,
                                          NOT_ALLOWED_TEXT, STORAGE_REJECTED_TEXT, InspectionClosed,
                                          InspectionDeleting, InspectionError, InspectionLocked, ServerRejected,
                                          UploadNotAllowed)
from nexus_desktop.nexus.session import SessionLost
from nexus_desktop.nexus.upload import FORBIDDEN_TEXT, StorageForbidden
from nexus_desktop.nexus.uploader import UploadReport
from nexus_desktop.storage import pending, project_cache, ready
from tests.test_ready import make_state
from tests.test_ui_import import ASSETS, PROJECT, USER


@pytest.fixture(autouse=True)
def appdata(monkeypatch, tmp_path):
    """pending.json y la lista del proyecto van al APPDATA de la prueba, nunca al real."""
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))


def report(**kw) -> UploadReport:
    data = dict(inserted={"captures": 3}, updated={}, skipped={}, errors=[])
    data.update(kw)
    return UploadReport(**data)


def err(code: str) -> dict:
    return {"path": "/inspection", "code": code}


@pytest.mark.parametrize("rep, exc, expected", [
    # por excepción
    (None, InspectionClosed(), "closed"),
    (None, UploadNotAllowed(), "not_allowed"),
    # «blocked» solo por eliminación: el uploader reclasifica el 403 de Storage preguntando a NEXUS;
    # si llegara sin clasificar, no es terminal
    (None, StorageForbidden("sin permiso"), "interrupted"),
    # rechazo que respondió NEXUS (determinista): es de esa máquina, se sigue con la próxima
    (None, ServerRejected(ASSET_NOT_IN_PROJECT_TEXT), "errors"),
    (None, ServerRejected(STORAGE_REJECTED_TEXT), "errors"),
    (None, InspectionError(GENERIC_TEXT), "interrupted"),  # red al abrir la inspección: se reintenta
    (None, InspectionDeleting("se está eliminando"), "blocked"),  # terminal, como el código del reporte
    (None, InspectionLocked(LOCKED_TEXT), "approved"),  # aprobada: terminal, no detiene la jornada
    # problemas de esa máquina (datos guardados ilegibles, fuera de la lista): no detienen la jornada
    (None, ready.ReadyError("El archivo está dañado."), "errors"),
    (None, MachineGone(), "errors"),
    (None, ConnectionError("red caída"), "interrupted"),
    (None, SessionLost("sesión"), "interrupted"),
    (None, RuntimeError("otra"), "interrupted"),
    # por el reporte, en orden
    (report(errors=[err("bad_path"), err("inspection_deleting")]), None, "blocked"),
    (report(errors=[err("inspection_incomplete"), err("inspection_deleting")]), None, "blocked"),
    (report(errors=[err("bad_path"), err("inspection_incomplete")]), None, "incomplete"),
    (report(errors=[err("bad_path")], cancelled=True), None, "errors"),
    (report(cancelled=True, skipped={"local_files": ["x.jpg"]}), None, "cancelled"),
    (report(skipped={"local_files": ["x.jpg"]}, retryable_warnings=["posición"]), None, "partial"),
    # la posición o el cierre no se guardaron (red): no está completa ni cerrada; se reintenta
    (report(warnings=["posición"], retryable_warnings=["posición"]), None, "interrupted"),
    # completa (un aviso permanente es solo una nota)
    (report(), None, None),
    (report(warnings=["Sin foto _ID: sin posición de la turbina."]), None, None),
])
def test_outcome_classification(rep, exc, expected):
    assert outcome(rep, exc) == expected


# --- upload_all ---------------------------------------------------------------------------------

def workday(tmp_path, n: int = 3, with_files: bool = False) -> list[pending.PendingUpload]:
    """n máquinas «Lista para subir» del usuario, con la lista del proyecto guardada."""
    project_cache.save(USER, PROJECT, ASSETS)
    for i in range(n):
        folder = tmp_path / f"WTG {i + 1:02d}"
        if with_files:
            state = make_state(tmp_path, name=folder.name)
            ready.save_ready(state)
        pending.save_status(folder, PROJECT.name, ASSETS[i].name, "ready", project_id=PROJECT.id,
                            asset_id=ASSETS[i].id, user=USER)
    return pending.load()


class FakeOne:
    """upload_one falso: un resultado por máquina (reporte o excepción), en orden."""

    def __init__(self, *results):
        self.results = list(results)
        self.calls: list[str] = []

    def __call__(self, entry):
        self.calls.append(entry.asset)
        result = self.results[len(self.calls) - 1]
        if isinstance(result, BaseException):
            raise result
        return result


def run(entries, fake, cancel=None):
    seen: list[BatchResult] = []
    results = upload_all(entries, fake, seen.append, cancel or threading.Event())
    assert seen == results  # on_result recibe cada resultado al terminar cada máquina
    return results


def statuses() -> dict[str, str]:
    return {e.asset: e.status for e in pending.load()}


def test_upload_all_success_removes_and_marks_closed(tmp_path):
    entries = workday(tmp_path, 2, with_files=True)
    fake = FakeOne(report(), report())
    results = run(entries, fake)
    assert fake.calls == ["WTG-01", "WTG-02"]
    assert [(r.folder, r.asset, r.status) for r in results] == [
        (entries[0].folder, "WTG-01", None), (entries[1].folder, "WTG-02", None)]
    assert all(r.message for r in results)
    assert pending.load() == []  # subidas: salen de la jornada
    for entry in entries:
        assert ready.load_ready(Path(entry.folder)).status == "uploaded"  # los datos se conservan
    closed = {a.id: a.closed for a in project_cache.load(USER, PROJECT.id).assets}
    assert closed["a1"] and closed["a2"]  # ya no se ofrecen en la lista guardada


def test_upload_all_marks_closed_and_continues(tmp_path):
    entries = workday(tmp_path, 3)
    fake = FakeOne(report(), InspectionClosed(), report())
    results = run(entries, fake)
    assert fake.calls == ["WTG-01", "WTG-02", "WTG-03"]  # la cerrada no detiene a las demás
    assert [r.status for r in results] == [None, "closed", None]
    assert results[1].message == CLOSED_TEXT
    assert statuses() == {"WTG-02": "closed"}  # queda en la jornada con su error
    item = pending.load()[0]
    assert (item.project_id, item.asset_id, item.user) == ("p1", "a2", USER)


@pytest.mark.parametrize("status, rep", [
    ("errors", report(errors=[err("bad_path")])),
    ("incomplete", report(errors=[err("inspection_incomplete")])),
    ("partial", report(skipped={"local_files": ["x.jpg"]})),
    ("blocked", report(errors=[err("inspection_deleting")])),
])
def test_upload_all_continues_after_machine_errors(tmp_path, status, rep):
    entries = workday(tmp_path, 2)
    fake = FakeOne(rep, report())
    results = run(entries, fake)
    assert [r.status for r in results] == [status, None]
    assert results[0].message == pending.status_text(status)
    assert statuses() == {"WTG-01": status}


@pytest.mark.parametrize("exc, message", [
    (ready.ReadyError("El archivo de la inspección guardada está dañado."),
     "El archivo de la inspección guardada está dañado."),
    (MachineGone(), "La máquina ya no está en la lista del proyecto; descarga la lista de nuevo o vuelve a "
                    "importar la carpeta."),
    (InspectionLocked(LOCKED_TEXT), "La inspección de esta turbina ya está aprobada; no se pueden subir más fotos."),
])
def test_upload_all_machine_problem_does_not_stop(tmp_path, exc, message):
    """Un problema de esa máquina (datos guardados que no se leen, máquina fuera de la lista,
    inspección aprobada) no detiene «Subir todas» en la misma máquina cada vez: se sigue."""
    entries = workday(tmp_path, 2)
    fake = FakeOne(exc, report())
    results = run(entries, fake)
    assert fake.calls == ["WTG-01", "WTG-02"]
    assert [r.status for r in results] == [outcome(None, exc), None]
    assert results[0].message == message
    assert statuses() == {"WTG-01": outcome(None, exc)}
    assert MACHINE_GONE_TEXT == str(MachineGone())


def test_upload_all_stops_on_not_allowed(tmp_path):
    entries = workday(tmp_path, 3)
    fake = FakeOne(report(), UploadNotAllowed(), report())
    results = run(entries, fake)
    assert fake.calls == ["WTG-01", "WTG-02"]  # la licencia ya no sirve: no se sigue intentando
    assert [r.status for r in results] == [None, "not_allowed"]
    assert results[1].message == NOT_ALLOWED_TEXT
    assert statuses() == {"WTG-02": "not_allowed", "WTG-03": "ready"}  # las siguientes, como estaban


def test_upload_all_stops_on_network_error_keeps_rest(tmp_path):
    entries = workday(tmp_path, 3)
    fake = FakeOne(ConnectionError("red caída"), report(), report())
    results = run(entries, fake)
    assert fake.calls == ["WTG-01"]
    assert [r.status for r in results] == ["interrupted"]
    assert statuses() == {"WTG-01": "interrupted", "WTG-02": "ready", "WTG-03": "ready"}
    # volver a pulsar «Subir todas» continúa con las que quedan
    fake = FakeOne(report(), report(), report())
    assert [r.status for r in run(pending.load(), fake)] == [None, None, None]
    assert pending.load() == []


def test_upload_all_stops_when_cancelled(tmp_path):
    entries = workday(tmp_path, 3)
    cancel = threading.Event()

    def one(entry):
        cancel.set()  # se cancela mientras sube la primera
        return report(cancelled=True)

    results = upload_all(entries, one, lambda _r: None, cancel)
    assert [r.status for r in results] == ["cancelled"]
    assert statuses() == {"WTG-01": "cancelled", "WTG-02": "ready", "WTG-03": "ready"}


def test_upload_all_marks_in_progress_while_uploading(tmp_path):
    entries = workday(tmp_path, 2)
    seen = []

    def one(entry):
        seen.append(statuses()[entry.asset])
        return report()

    upload_all(entries, one, lambda _r: None, threading.Event())
    assert seen == ["in_progress", "in_progress"]


def test_upload_all_survives_unwritable_lists(tmp_path, monkeypatch):
    """Un fallo al escribir la jornada o la lista guardada no detiene la subida (solo son ayudas)."""
    entries = workday(tmp_path, 2)

    def broken(*_a, **_k):
        raise OSError("disco lleno")

    monkeypatch.setattr(batch.pending, "save_status", broken)
    monkeypatch.setattr(batch.pending, "remove", broken)
    monkeypatch.setattr(batch.project_cache, "mark_closed", broken)
    results = run(entries, FakeOne(InspectionClosed(), report()))
    assert [r.status for r in results] == ["closed", None]


def test_workday_entries_are_the_owners_uploadable_ones(tmp_path):
    entries = workday(tmp_path, 2, with_files=True)
    other = tmp_path / "otra"
    pending.save_status(other, "P", "WTG-09", "ready", project_id="p1", asset_id="a9", user="otro@nexus.test")
    legacy = tmp_path / "vieja"
    pending.save_status(legacy, "P", "WTG 25", "ready")  # sin ids
    pending.save_status(Path(entries[1].folder), "", "", "blocked")  # se está eliminando: no se reintenta
    approved = tmp_path / "aprobada"  # ya aprobada en NEXUS: tampoco se reintenta
    state = make_state(tmp_path, name="aprobada")
    ready.save_ready(state)
    pending.save_status(approved, "P", "WTG-03", "approved", project_id="p1", asset_id="a3", user=USER)
    nodata = tmp_path / "sin datos"  # sin el JSON de la carpeta: hay que reimportarla
    pending.save_status(nodata, "P", "WTG-03", "ready", project_id="p1", asset_id="a3", user=USER)
    assert [e.asset for e in batch.workday_entries("TEC@nexus.test")] == ["WTG-01"]
    assert batch.workday_entries("otro@nexus.test") == []  # su carpeta no tiene datos guardados
    assert batch.workday_entries("") == []


# --- rechazos a mitad de una máquina, con el uploader real (§5.6) -------------------------------

def api(code: str, message: str) -> APIError:
    return APIError({"code": code, "message": message, "details": None})


NETWORK = ConnectionError("sin red")


def machine_one_real(tmp_path, monkeypatch, *, storage_403=False, open_errors=(), ingest_error=None):
    """upload_one: WTG-01 corre el uploader real contra un NEXUS falso que falla como se pide; las
    demás suben bien. `open_errors`: una excepción (o None: responde bien) por llamada a
    desktop_open_inspection, en orden (la primera abre; la segunda es la consulta tras el 403)."""
    from nexus_desktop.nexus import uploader
    from tests import test_uploader as tu

    monkeypatch.setattr(uploader, "read_exif", lambda path, exiftool: {})
    _root, plan, client, tus = tu.setup(tmp_path / "maquina1")
    base, opens = client.rpc_handler, list(open_errors)

    def handler(name, params):
        if name == "desktop_open_inspection" and opens:
            error = opens.pop(0)
            if error is not None:
                raise error
        if name == "ingest_manifest" and ingest_error is not None:
            raise ingest_error
        return base(name, params)

    client.rpc_handler = handler
    if storage_403:
        def deny(_tus):
            raise StorageForbidden(FORBIDDEN_TEXT)
        tus.hook = deny
    calls: list[str] = []

    def one(entry):
        calls.append(entry.asset)
        return tu.run(plan, client, tus) if entry.asset == "WTG-01" else report()

    return one, calls


@pytest.mark.parametrize("kw, status, message", [
    # (a) 403 de Storage con la inspección ya abierta: se pregunta a NEXUS la causa real
    (dict(storage_403=True, open_errors=[None, api("P0001", "inspection_closed")]), "closed", CLOSED_TEXT),
    (dict(storage_403=True, open_errors=[None, api("P0001", "inspection_deleting")]), "blocked",
     pending.status_text("blocked")),
    (dict(storage_403=True, open_errors=[None, api("P0001", "inspection_locked")]), "approved", LOCKED_TEXT),
    (dict(storage_403=True, open_errors=[None, None]), "errors", STORAGE_REJECTED_TEXT),  # sigue abierta
    # (b) ingest_manifest rechaza por cierre, aprobación o eliminación
    (dict(ingest_error=api("P0001", "inspection_closed")), "closed", CLOSED_TEXT),
    (dict(ingest_error=api("P0001", "inspection_locked")), "approved", LOCKED_TEXT),
    (dict(ingest_error=api("P0001", "inspection_deleting")), "blocked", pending.status_text("blocked")),
    # (c) rechazo determinista al abrir: la máquina ya no es del proyecto
    (dict(open_errors=[api("22023", "asset_not_in_project")]), "errors", ASSET_NOT_IN_PROJECT_TEXT),
], ids=["403-cerrada", "403-eliminando", "403-aprobada", "403-abierta", "ingest-cerrada", "ingest-aprobada",
        "ingest-eliminando", "activo-fuera"])
def test_upload_all_mid_machine_rejection_continues(tmp_path, monkeypatch, kw, status, message):
    """La máquina 1 queda con su estado y su texto; la 2 se sube. Al reactivar, la misma subida se
    repite sin duplicar: nada queda como «blocked» salvo la eliminación."""
    entries = workday(tmp_path, 2)
    one, calls = machine_one_real(tmp_path, monkeypatch, **kw)
    results = run(entries, one)
    assert calls == ["WTG-01", "WTG-02"]
    assert [r.status for r in results] == [status, None]
    assert results[0].message == message
    assert statuses() == {"WTG-01": status}


@pytest.mark.parametrize("kw, status", [
    (dict(storage_403=True, open_errors=[None, api("42501", "not_allowed")]), "not_allowed"),
    (dict(storage_403=True, open_errors=[None, NETWORK]), "interrupted"),  # no se pudo preguntar
    (dict(ingest_error=api("42501", "not_allowed")), "not_allowed"),
    (dict(open_errors=[NETWORK]), "interrupted"),  # red al abrir: se reintenta, no es de la máquina
], ids=["403-sin-permiso", "403-sin-red", "ingest-sin-permiso", "abrir-sin-red"])
def test_upload_all_mid_machine_stop(tmp_path, monkeypatch, kw, status):
    entries = workday(tmp_path, 2)
    one, calls = machine_one_real(tmp_path, monkeypatch, **kw)
    results = run(entries, one)
    assert calls == ["WTG-01"]
    assert [r.status for r in results] == [status]
    assert statuses() == {"WTG-01": status, "WTG-02": "ready"}


def test_upload_all_incomplete_message_lists_missing_faces(tmp_path):
    entries = workday(tmp_path, 2)
    missing = ["B-PS", "B-SS", "C-LE"]
    rep = report(errors=[{"path": "/inspection", "code": "inspection_incomplete", "missing": missing}])
    results = run(entries, FakeOne(rep, report()))
    assert [r.status for r in results] == ["incomplete", None]
    assert missing_text(missing) in results[0].message and "pala B (PS, SS)" in results[0].message
