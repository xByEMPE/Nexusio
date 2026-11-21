"""Preferencias locales de Hermes: el correo recordado y el último ID de inspección por carpeta (`%APPDATA%/NEXUS/hermes.json`).

Nunca se guarda la contraseña ni el token. El archivo es aparte de config.json (que escribe el
instalador y valida la configuración de NEXUS).
"""
from __future__ import annotations

import json
import os
from pathlib import Path

from nexus_desktop import config
from nexus_desktop.storage.jsonio import write_json_atomic

FILE = "hermes.json"


def _path() -> Path:
    return config.data_dir() / FILE


def _read() -> dict:
    try:
        data = json.loads(_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write(data: dict) -> None:
    if not data:
        _path().unlink(missing_ok=True)
    else:
        write_json_atomic(_path(), data)


def load_email() -> str:
    """Correo recordado, o "" si no hay (nunca falla)."""
    value = _read().get("email")
    return value.strip() if isinstance(value, str) else ""


def save_email(email: str) -> None:
    """Guarda solo el correo (con "" lo quita). Los errores de disco se propagan como OSError."""
    data = _read()
    if email.strip():
        data["email"] = email.strip()
    else:
        data.pop("email", None)
    _write(data)


def _folder_key(folder) -> str:
    return os.path.normcase(os.path.normpath(str(folder)))


def load_inspection_id(folder) -> str:
    """ID de inspección SGRE ingresado antes para la carpeta de esa turbina, o "" (nunca falla).
    No es un secreto; el Importador lo usa para rellenar InspectionId en el Excel."""
    ids = _read().get("inspection_ids")
    value = ids.get(_folder_key(folder)) if isinstance(ids, dict) else None
    return value if isinstance(value, str) and value.isascii() and value.isdigit() else ""


def save_inspection_id(folder, inspection_id: int | str) -> None:
    data = _read()
    ids = data.get("inspection_ids") if isinstance(data.get("inspection_ids"), dict) else {}
    ids[_folder_key(folder)] = str(inspection_id)
    data["inspection_ids"] = ids
    _write(data)
