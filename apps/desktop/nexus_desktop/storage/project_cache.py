"""Lista de turbinas del proyecto guardada en disco para trabajar sin conexión.

Ruta: config.data_dir()/proyectos/<sha256(correo en minúsculas)[:16]>/<project_id>.json. El último
usuario (y su último proyecto) va en config.data_dir()/ultimo_usuario.json. Solo datos del proyecto,
nunca tokens. Las lecturas son tolerantes: archivo ausente o dañado = sin caché.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path

from nexus_desktop.nexus.projects import Asset, Project
from nexus_desktop.storage import jsonio

LAST_USER_FILE = "ultimo_usuario.json"
CACHE_DATE_TEXT = "Lista descargada el {fecha}"


@dataclass
class CachedProject:
    project: Project
    assets: list[Asset]
    downloaded_at: str


def _base(base_dir: Path | None) -> Path:
    if base_dir is None:
        from nexus_desktop import config

        base_dir = config.data_dir()
    return Path(base_dir)


def _user_dir(email: str, base_dir: Path | None) -> Path:
    digest = hashlib.sha256(email.casefold().encode("utf-8")).hexdigest()[:16]
    return _base(base_dir) / "proyectos" / digest


def _file(email: str, project_id: str, base_dir: Path | None) -> Path:
    return _user_dir(email, base_dir) / f"{project_id}.json"


def _read(path: Path) -> CachedProject | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        assets = []
        for a in data["assets"]:
            a = dict(a)
            a["required_blades"] = tuple(a["required_blades"])
            assets.append(Asset(**a))
        return CachedProject(Project(**data["project"]), assets, str(data["downloaded_at"]))
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


def save(email: str, project: Project, assets: list[Asset], base_dir: Path | None = None,
         now=datetime.now) -> CachedProject:
    cached = CachedProject(project, list(assets), now().replace(microsecond=0).isoformat())
    jsonio.write_json_atomic(
        _file(email, project.id, base_dir),
        {"project": asdict(project), "assets": [asdict(a) for a in cached.assets],
         "downloaded_at": cached.downloaded_at},
    )
    return cached


def load(email: str, project_id: str, base_dir: Path | None = None) -> CachedProject | None:
    return _read(_file(email, project_id, base_dir))


def list_cached(email: str, base_dir: Path | None = None) -> list[CachedProject]:
    folder = _user_dir(email, base_dir)
    if not folder.is_dir():
        return []
    items = [c for c in (_read(p) for p in folder.glob("*.json")) if c is not None]
    return sorted(items, key=lambda c: c.project.name.casefold())


def mark_closed(email: str, project_id: str, asset_id: str, base_dir: Path | None = None) -> None:
    cached = load(email, project_id, base_dir)
    if cached is None:
        return
    for a in cached.assets:
        if a.id == asset_id:
            a.closed = True
    jsonio.write_json_atomic(
        _file(email, project_id, base_dir),
        {"project": asdict(cached.project), "assets": [asdict(a) for a in cached.assets],
         "downloaded_at": cached.downloaded_at},
    )


def _read_last(base_dir: Path | None) -> dict:
    try:
        data = json.loads((_base(base_dir) / LAST_USER_FILE).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def last_user(base_dir: Path | None = None) -> str | None:
    email = _read_last(base_dir).get("email")
    return email if isinstance(email, str) and email else None


def last_project(base_dir: Path | None = None) -> str | None:
    pid = _read_last(base_dir).get("project_id")
    return pid if isinstance(pid, str) and pid else None


def set_last_user(email: str, project_id: str | None = None, base_dir: Path | None = None) -> None:
    """Recuerda el correo y el proyecto elegido. Sin `project_id` conserva el guardado si el correo
    no cambió (sin distinguir mayúsculas) y lo borra si cambió."""
    if project_id is None:
        prev = last_user(base_dir)
        if prev is not None and prev.casefold() == email.casefold():
            project_id = last_project(base_dir)
    jsonio.write_json_atomic(_base(base_dir) / LAST_USER_FILE, {"email": email, "project_id": project_id})


def date_text(downloaded_at: str) -> str:
    return CACHE_DATE_TEXT.format(fecha=datetime.fromisoformat(downloaded_at).strftime("%d/%m/%Y %H:%M"))
