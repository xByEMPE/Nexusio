from __future__ import annotations

from datetime import datetime

from nexus_desktop.nexus.projects import Asset, Project
from nexus_desktop.storage import project_cache

P = Project(id="p1", name="Parque", organization_id="o1", client_name="Cliente")
ASSETS = [
    Asset(id="a1", name="WTG01", status_hint="x", site_name="Norte", required_blades=("A", "B"),
          inspection_id="i1", closed=False),
    Asset(id="a2", name="WTG02", status_hint=None),
]
NOW = lambda: datetime(2026, 12, 13, 9, 5, 7, 123)  # noqa: E731


def test_save_and_load_roundtrip(tmp_path):
    saved = project_cache.save("a@b.cl", P, ASSETS, base_dir=tmp_path, now=NOW)
    assert saved.downloaded_at == "2026-12-13T09:05:07"
    got = project_cache.load("a@b.cl", "p1", base_dir=tmp_path)
    assert got == saved
    assert got.project == P and got.assets == ASSETS
    assert isinstance(got.assets[0].required_blades, tuple)


def test_cache_is_per_user(tmp_path):
    project_cache.save("A@B.cl", P, ASSETS, base_dir=tmp_path)
    assert project_cache.load("a@b.CL", "p1", base_dir=tmp_path) is not None
    assert project_cache.load("otro@b.cl", "p1", base_dir=tmp_path) is None
    assert project_cache.list_cached("otro@b.cl", base_dir=tmp_path) == []


def test_list_cached_sorted_by_name(tmp_path):
    project_cache.save("a@b.cl", Project("p2", "Zeta", "o"), [], base_dir=tmp_path)
    project_cache.save("a@b.cl", Project("p3", "Alfa", "o"), [], base_dir=tmp_path)
    assert [c.project.name for c in project_cache.list_cached("a@b.cl", base_dir=tmp_path)] == ["Alfa", "Zeta"]


def test_corrupt_cache_returns_none(tmp_path):
    project_cache.save("a@b.cl", P, ASSETS, base_dir=tmp_path)
    for f in tmp_path.rglob("p1.json"):
        f.write_text("{no json", encoding="utf-8")
    assert project_cache.load("a@b.cl", "p1", base_dir=tmp_path) is None
    assert project_cache.list_cached("a@b.cl", base_dir=tmp_path) == []


def test_mark_closed_updates_asset(tmp_path):
    project_cache.save("a@b.cl", P, ASSETS, base_dir=tmp_path)
    project_cache.mark_closed("a@b.cl", "p1", "a2", base_dir=tmp_path)
    got = project_cache.load("a@b.cl", "p1", base_dir=tmp_path)
    assert [a.closed for a in got.assets] == [False, True]
    project_cache.mark_closed("a@b.cl", "nope", "a2", base_dir=tmp_path)  # sin caché: no falla


def test_last_user_roundtrip(tmp_path):
    assert project_cache.last_user(base_dir=tmp_path) is None
    project_cache.set_last_user("a@b.cl", base_dir=tmp_path)
    assert project_cache.last_user(base_dir=tmp_path) == "a@b.cl"
    assert project_cache.last_project(base_dir=tmp_path) is None


def test_last_project_kept_and_cleared(tmp_path):
    project_cache.set_last_user("a@b.cl", "p1", base_dir=tmp_path)
    assert project_cache.last_project(base_dir=tmp_path) == "p1"
    project_cache.set_last_user("a@b.cl", base_dir=tmp_path)  # mismo correo: se conserva
    assert project_cache.last_project(base_dir=tmp_path) == "p1"
    project_cache.set_last_user("A@B.cl", base_dir=tmp_path)  # mismo correo salvo mayúsculas
    assert project_cache.last_project(base_dir=tmp_path) == "p1"
    project_cache.set_last_user("otro@b.cl", base_dir=tmp_path)  # cambia: se borra
    assert project_cache.last_project(base_dir=tmp_path) is None
    assert project_cache.last_user(base_dir=tmp_path) == "otro@b.cl"


def test_last_user_corrupt_file(tmp_path):
    (tmp_path / "ultimo_usuario.json").write_text("xx", encoding="utf-8")
    assert project_cache.last_user(base_dir=tmp_path) is None
    assert project_cache.last_project(base_dir=tmp_path) is None


def test_date_text():
    assert project_cache.date_text("2026-12-13T09:05:00") == "Lista descargada el 13/12/2026 09:05"
