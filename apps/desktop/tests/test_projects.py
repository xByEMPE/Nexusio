import json

import pytest
from postgrest.exceptions import APIError

from nexus_desktop.nexus import projects
from nexus_desktop.nexus.projects import (ASSET_NOT_IN_PROJECT_TEXT, CLOSED_TEXT, NOT_ALLOWED_TEXT, REJECTED_TEXT,
                                          ServerRejected, Asset, InspectionClosed, InspectionError,
                                          InspectionIncomplete, InspectionLocked, Project, UploadNotAllowed,
                                          close_inspection, list_assets, list_projects, resolve_inspection,
                                          rpc_error, save_position)
from nexus_desktop.storage.local_index import LocalIndex
from tests.conftest import FakeClient

OLD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
NEW = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"


def test_list_projects_uses_rpc():
    c = FakeClient()
    c.rpc_handler = lambda name, params: [{"id": "p1", "name": "Parque", "organization_id": "o1",
                                           "client_name": "Cliente SA"}]
    assert list_projects(c) == [Project("p1", "Parque", "o1", "Cliente SA")]
    assert c.rpc_calls == [("desktop_projects", {})]
    c.rpc_handler = lambda name, params: []
    assert list_projects(c) == []


def test_list_assets_maps_required_blades_and_closed():
    c = FakeClient()
    c.rpc_handler = lambda name, params: [
        {"id": "a1", "name": "WTG-01", "site_name": "Norte", "lat": 1, "lon": 2, "required_blades": ["A", "C"],
         "inspection": {"id": "i1", "status": "captured", "closed_at": "2026-12-13T10:00:00Z"}},
        {"id": "a2", "name": "WTG-02", "site_name": "Sur", "lat": None, "lon": None,
         "required_blades": ["A", "B", "C"], "inspection": {"id": "i2", "status": "pending", "closed_at": None}},
        {"id": "a3", "name": "WTG-03", "site_name": "Sur", "lat": None, "lon": None,
         "required_blades": ["B"], "inspection": None}]
    assert list_assets(c, "p1") == [
        Asset("a1", "WTG-01", "captured", "Norte", ("A", "C"), "i1", True),
        Asset("a2", "WTG-02", "pending", "Sur", ("A", "B", "C"), "i2", False),
        Asset("a3", "WTG-03", None, "Sur", ("B",), None, False)]
    assert c.rpc_calls[0] == ("desktop_project_turbines", {"p_project": "p1"})


def test_resolve_inspection_sends_indexed_id_and_saves_returned(tmp_path):
    c, index = FakeClient(), LocalIndex(tmp_path)
    index.set_inspection("a", OLD)
    c.rpc_handler = lambda name, params: {"id": NEW, "status": "captured", "created": False}
    assert resolve_inspection(c, "p", "a", index) == NEW
    assert c.rpc_calls == [("desktop_open_inspection",
                            {"p_project": "p", "p_asset": "a", "p_inspection": OLD})]
    assert LocalIndex(tmp_path).inspection_id("a") == NEW
    # sin id en el índice se manda null
    c2 = FakeClient()
    c2.rpc_handler = lambda name, params: {"id": NEW, "status": "captured", "created": True}
    resolve_inspection(c2, "p", "a", LocalIndex(tmp_path / "x") if (tmp_path / "x").mkdir() is None else None)
    assert c2.rpc_calls[0][1]["p_inspection"] is None


def api(code, message, details=None):
    return APIError({"code": code, "message": message, "details": details})


def test_rpc_error_maps_codes():
    assert isinstance(rpc_error(api("42501", "not_allowed")), UploadNotAllowed)
    assert str(rpc_error(api("42501", "not_allowed"))) == NOT_ALLOWED_TEXT
    e = rpc_error(api("P0001", "inspection_closed"))
    assert isinstance(e, InspectionClosed) and str(e) == CLOSED_TEXT
    e = rpc_error(api("P0001", "inspection_locked"))
    assert isinstance(e, InspectionLocked) and "aprobada" in str(e)
    e = rpc_error(api("P0001", "inspection_deleting"))
    assert isinstance(e, InspectionError) and str(e) == "La inspección de esta turbina se está eliminando en NEXUS."
    e = rpc_error(api("P0001", "inspection_incomplete", json.dumps(["B-PS", "B-SS"])))
    assert isinstance(e, InspectionIncomplete) and e.missing == ["B-PS", "B-SS"]
    assert rpc_error(api("P0001", "inspection_incomplete", ["C-LE"])).missing == ["C-LE"]
    # Rechazos que el servidor respondió (deterministas): ServerRejected, que no es de red
    e = rpc_error(api("22023", "asset_not_in_project"))
    assert isinstance(e, ServerRejected) and str(e) == ASSET_NOT_IN_PROJECT_TEXT
    e = rpc_error(api("22023", "invalid_blades"))
    assert type(e) is ServerRejected and str(e) == REJECTED_TEXT
    assert type(rpc_error(api("23505", "duplicate key"))) is ServerRejected
    assert type(rpc_error(api("P0001", "otra_cosa"))) is ServerRejected
    assert isinstance(rpc_error(api("22023", "invalid_position")), ServerRejected)
    # Lo que no se sabe determinista (PostgREST, tiempo agotado…) sigue siendo transitorio
    assert type(rpc_error(api("PGRST301", "JWT expired"))) is InspectionError
    assert type(rpc_error(api("57014", "canceling statement due to statement timeout"))) is InspectionError
    assert type(rpc_error(RuntimeError("Bearer eyJsecreto"))) is InspectionError
    assert "eyJ" not in str(rpc_error(RuntimeError("Bearer eyJsecreto")))


def test_save_position_uses_rpc():
    c = FakeClient()
    save_position(c, "i1", 40.5, -3.5, "gps")
    assert c.rpc_calls == [("desktop_save_position",
                            {"p_inspection": "i1", "p_lat": 40.5, "p_lon": -3.5, "p_source": "gps"})]
    assert c.updated == []


def test_close_inspection_uses_rpc_and_translates():
    c = FakeClient()
    close_inspection(c, "i1")
    assert c.rpc_calls == [("desktop_close_inspection", {"p_inspection": "i1"})]

    def boom(name, params):
        raise api("P0001", "inspection_incomplete", '["A-LE"]')
    c.rpc_handler = boom
    with pytest.raises(InspectionIncomplete) as exc:
        close_inspection(c, "i1")
    assert exc.value.missing == ["A-LE"]


def test_old_helpers_removed():
    assert not hasattr(projects, "choose_inspection") and not hasattr(projects, "_find")


def test_resolve_inspection_network_failure_raises_readable_error(tmp_path):
    c = FakeClient()

    def boom(name, params):
        raise RuntimeError("Bearer eyJsecreto")
    c.rpc_handler = boom
    with pytest.raises(InspectionError) as exc:
        resolve_inspection(c, "p", "a", LocalIndex(tmp_path))
    assert "No se pudo crear la inspección" in str(exc.value) and "eyJ" not in str(exc.value)


def test_resolve_inspection_session_lost_and_api_errors_propagate(tmp_path):
    from nexus_desktop.nexus.session import SessionLost
    c = FakeClient()
    c.rpc_handler = lambda name, params: (_ for _ in ()).throw(SessionLost("x"))
    with pytest.raises(SessionLost):
        resolve_inspection(c, "p", "a", LocalIndex(tmp_path))
    c.rpc_handler = lambda name, params: (_ for _ in ()).throw(api("P0001", "inspection_closed"))
    with pytest.raises(InspectionClosed):
        resolve_inspection(c, "p", "a", LocalIndex(tmp_path))


def test_list_assets_required_blades_none_defaults_but_empty_kept():
    c = FakeClient()
    row = {"name": "W", "site_name": "", "inspection": None}
    c.rpc_handler = lambda name, params: [{**row, "id": "a1", "required_blades": None},
                                          {**row, "id": "a2"},
                                          {**row, "id": "a3", "required_blades": []}]
    assert [a.required_blades for a in list_assets(c, "p")] == [("A", "B", "C"), ("A", "B", "C"), ()]


def test_resolve_inspection_server_rejection_is_not_network(tmp_path):
    """asset_not_in_project lo respondió el servidor: ServerRejected con su texto, no el genérico de red."""
    c = FakeClient()
    c.rpc_handler = lambda name, params: (_ for _ in ()).throw(api("22023", "asset_not_in_project"))
    with pytest.raises(ServerRejected) as exc:
        resolve_inspection(c, "p", "a", LocalIndex(tmp_path))
    assert str(exc.value) == ASSET_NOT_IN_PROJECT_TEXT
    c.rpc_handler = lambda name, params: (_ for _ in ()).throw(ConnectionError("sin red"))
    with pytest.raises(InspectionError) as exc:
        resolve_inspection(c, "p", "a", LocalIndex(tmp_path))
    assert not isinstance(exc.value, ServerRejected)
