"""La jornada: máquinas por subir que conoce la app (config.data_dir()/pending.json).

Lista pequeña por usuario de Windows para la «Jornada» del inicio y «Subir todas».
La escribe el final de la verificación («Agregar a la jornada»: `ready`, «Lista para subir», con los
nombres y los ids del proyecto y la máquina elegidos al importar y el correo del usuario en
minúsculas: la jornada es de quien la armó), la subida al empezar cada máquina (`in_progress`) y
al terminarla (completa: se quita; si no, el estado de `nexus.batch.outcome`: `cancelled`,
`errors`, `interrupted`, `blocked` (inspección en eliminación o sin permiso en Storage: no se
reintenta), `approved` (inspección ya aprobada: tampoco se reintenta), `partial` si se omitieron fotos dañadas, `closed` (NEXUS cerró la máquina),
`not_allowed` (la cuenta ya no puede cargar en el proyecto) o `incomplete` (NEXUS rechazó el
cierre)). Solo guarda la ruta de la carpeta WTG, los nombres y los ids del proyecto y la turbina,
el correo, el estado y la fecha: nunca tokens ni datos de la sesión. Las entradas anteriores (sin
ids ni correo) se leen con esos campos vacíos. El avance real de la subida está en el índice de la
carpeta (storage/local_index.py).
"""
from __future__ import annotations

import json
import os
import threading
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path

from nexus_desktop.nexus.projects import CLOSED_TEXT, LOCKED_TEXT, NOT_ALLOWED_TEXT
from nexus_desktop.storage import jsonio

FILE_NAME = "pending.json"
STATUS_TEXT = {
    "ready": "Lista para subir",
    "in_progress": "Subida en curso o interrumpida",
    "interrupted": "Subida interrumpida",
    "cancelled": "Subida cancelada",
    "errors": "Subida con errores",
    "partial": "Algunas fotos no se subieron",
    "blocked": "Bloqueada: la inspección se está eliminando en NEXUS",
    "closed": CLOSED_TEXT,
    "not_allowed": NOT_ALLOWED_TEXT,
    "incomplete": "NEXUS rechazó el cierre: faltan secciones.",
    "approved": LOCKED_TEXT,
}
# Terminales: reintentar no sirve. No se ofrece subir ni reimportar (solo quitar) ni entran en
# «Subir todas».
TERMINAL_STATUSES = frozenset({"blocked", "approved"})
_FIELDS = ("folder", "project", "asset", "status", "updated_at", "project_id", "asset_id", "user")
_lock = threading.Lock()  # la escriben el hilo de Tk y el de la subida


@dataclass
class PendingUpload:
    folder: str
    project: str
    asset: str
    status: str
    updated_at: str
    project_id: str = ""
    asset_id: str = ""
    user: str = ""  # correo en minúsculas de quien la agregó a la jornada


def status_text(status: str) -> str:
    return STATUS_TEXT.get(status, "Subida sin terminar")


def _path(base_dir: Path | None) -> Path:
    if base_dir is None:
        from nexus_desktop import config

        base_dir = config.data_dir()
    return Path(base_dir) / FILE_NAME


def key(folder: str | Path) -> str:
    return os.path.normcase(os.path.normpath(str(folder)))


def _read(path: Path) -> list[PendingUpload]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):  # ausente o dañado: lista vacía (no es información crítica)
        return []
    if not isinstance(data, list):
        return []
    out = []
    for item in data:
        if isinstance(item, dict) and isinstance(item.get("folder"), str):
            out.append(PendingUpload(**{k: str(item.get(k) or "") for k in _FIELDS}))
    return out


def load(base_dir: Path | None = None) -> list[PendingUpload]:
    with _lock:
        return _read(_path(base_dir))


def save_status(folder: Path, project: str, asset: str, status: str, base_dir: Path | None = None, *,
                project_id: str = "", asset_id: str = "", user: str = "") -> None:
    """Crea o actualiza la entrada de `folder` (se conserva su lugar en la lista). Los ids vacíos
    conservan los ya guardados (la pantalla de subida escribe sin ellos). El usuario guardado no se
    reemplaza nunca: la jornada es de quien la armó (otra cuenta no se queda con la entrada)."""
    path = _path(base_dir)
    entry = PendingUpload(str(folder), project, asset, status, datetime.now().isoformat(timespec="seconds"),
                          project_id, asset_id, user.casefold())
    with _lock:
        items = _read(path)
        for n, item in enumerate(items):
            if key(item.folder) == key(folder):
                entry.project_id = entry.project_id or item.project_id
                entry.asset_id = entry.asset_id or item.asset_id
                entry.user = item.user or entry.user
                items[n] = entry
                break
        else:
            items.append(entry)
        jsonio.write_json_atomic(path, [asdict(i) for i in items])


def remove(folder: str | Path, base_dir: Path | None = None) -> None:
    path = _path(base_dir)
    with _lock:
        items = _read(path)
        kept = [i for i in items if key(i.folder) != key(folder)]
        if len(kept) != len(items):
            jsonio.write_json_atomic(path, [asdict(i) for i in kept])
