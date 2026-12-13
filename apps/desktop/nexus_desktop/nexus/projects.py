"""Proyectos, turbinas e inspección: todo pasa por las RPC `desktop_*`; la base decide qué ve y
qué puede cargar cada usuario (el importador no decide nada por rol)."""
from __future__ import annotations

import json
from dataclasses import dataclass

from postgrest.exceptions import APIError

from nexus_desktop.storage.local_index import LocalIndex

from .session import SessionLost

KIND = "wind_blade"

CLOSED_TEXT = "NEXUS ya cerró esta máquina; pide que la reabran si hay que volver a cargarla."
NOT_ALLOWED_TEXT = ("Tu cuenta ya no puede cargar en este proyecto "
                    "(la licencia está suspendida o ya no estás asignado).")
NO_PROJECTS_TEXT = ("No tienes proyectos donde puedas cargar. Si eres piloto del cliente, "
                    "el proyecto necesita licencia del paquete B activa o terminada.")
LOCKED_TEXT = "La inspección de esta turbina ya está aprobada; no se pueden subir más fotos."
DELETING_TEXT = "La inspección de esta turbina se está eliminando en NEXUS."
GENERIC_TEXT = ("No se pudo crear la inspección en NEXUS; revise la conexión y sus permisos "
                "sobre el proyecto e inténtelo de nuevo.")
ASSET_NOT_IN_PROJECT_TEXT = "La máquina ya no pertenece a este proyecto en NEXUS; descarga la lista de nuevo."
STORAGE_REJECTED_TEXT = "NEXUS rechazó algunas fotos; vuelve a intentar la subida."
REJECTED_TEXT = "NEXUS rechazó la operación para esta máquina; si se repite, avisa a soporte."


class InspectionLocked(Exception):
    """La inspección ya está aprobada y no admite más subidas."""


class InspectionError(Exception):
    """No se pudo crear o resolver la inspección (mensaje legible, sin datos sensibles)."""


class InspectionDeleting(InspectionError):
    """La inspección se está eliminando en NEXUS (terminal: reintentar no sirve)."""


class ServerRejected(InspectionError):
    """NEXUS respondió y rechazó lo pedido para ESTA máquina (determinista, no es de red ni de sesión):
    «Subir todas» la deja con errores y sigue con la próxima."""


class InvalidPosition(ServerRejected):
    """NEXUS rechazó la posición de la turbina (permanente)."""


class InspectionClosed(Exception):
    """NEXUS cerró la carga de esta máquina."""

    def __init__(self, text: str = CLOSED_TEXT):
        super().__init__(text)


class UploadNotAllowed(Exception):
    """La cuenta ya no puede cargar en el proyecto (licencia o asignación)."""

    def __init__(self, text: str = NOT_ALLOWED_TEXT):
        super().__init__(text)


class InspectionIncomplete(Exception):
    """Faltan caras de pala para cerrar la máquina (p. ej. ["B-PS"])."""

    def __init__(self, missing: list[str]):
        self.missing = list(missing)
        super().__init__("Faltan caras por cargar: " + ", ".join(self.missing))


@dataclass
class Project:
    id: str
    name: str  # projects.name
    organization_id: str
    client_name: str = ""


@dataclass
class Asset:
    id: str
    name: str  # assets.name
    status_hint: str | None  # estado de la inspección del activo en el proyecto, si existe
    site_name: str = ""
    required_blades: tuple[str, ...] = ("A", "B", "C")
    inspection_id: str | None = None
    closed: bool = False


def rpc_error(exc: Exception) -> Exception:
    """Traduce el error de PostgREST (`APIError` con `.code`, `.message` y `.details`)."""
    code, message = getattr(exc, "code", None), getattr(exc, "message", None)
    if code == "42501":
        return UploadNotAllowed()
    if code == "P0001":
        if message == "inspection_closed":
            return InspectionClosed()
        if message == "inspection_locked":
            return InspectionLocked(LOCKED_TEXT)
        if message == "inspection_deleting":
            return InspectionDeleting(DELETING_TEXT)
        if message == "inspection_incomplete":
            details = getattr(exc, "details", None)
            try:
                missing = json.loads(details) if isinstance(details, (str, bytes)) else details
                if not isinstance(missing, list):
                    raise ValueError
            except ValueError:
                missing = []
            return InspectionIncomplete([str(m) for m in missing])
    if code == "22023" and message == "invalid_position":
        return InvalidPosition(GENERIC_TEXT)
    if code == "22023" and message == "asset_not_in_project":
        return ServerRejected(ASSET_NOT_IN_PROJECT_TEXT)
    # Datos rechazados (22xxx), integridad (23xxx) u otro `raise` de la RPC (P0001): lo decidió el
    # servidor y repetir no cambia la respuesta. El resto (PostgREST, tiempo agotado…) es transitorio.
    if isinstance(code, str) and (code.startswith(("22", "23")) or code == "P0001"):
        return ServerRejected(REJECTED_TEXT)
    return InspectionError(GENERIC_TEXT)


def _rpc(client, name: str, params: dict):
    try:
        return client.rpc(name, params).execute().data
    except APIError as exc:  # red caída o sesión perdida (SessionLost) se propagan tal cual
        raise rpc_error(exc) from None


def list_projects(client) -> list[Project]:
    rows = _rpc(client, "desktop_projects", {})
    return [Project(r["id"], r["name"], r["organization_id"], r.get("client_name") or "")
            for r in rows or []]


def list_assets(client, project_id: str) -> list[Asset]:
    """Turbinas del proyecto con sus palas requeridas y el estado de su inspección."""
    rows = _rpc(client, "desktop_project_turbines", {"p_project": project_id})
    out = []
    for r in rows or []:
        insp = r.get("inspection")
        out.append(Asset(r["id"], r["name"], insp["status"] if insp else None, r.get("site_name") or "",
                         tuple(("A", "B", "C") if r.get("required_blades") is None else r["required_blades"]),
                         insp["id"] if insp else None,
                         bool(insp and insp.get("closed_at") is not None)))
    return out


def resolve_inspection(client, project_id: str, asset_id: str, index: LocalIndex) -> str:
    """Abre (o crea) la inspección de la máquina en el servidor, que decide cuál; el índice local
    solo propone su id. Falla con InspectionClosed, InspectionLocked, UploadNotAllowed, ServerRejected
    (rechazo que respondió el servidor) o InspectionError (red u otro fallo transitorio)."""
    try:
        data = _rpc(client, "desktop_open_inspection", {
            "p_project": project_id, "p_asset": asset_id, "p_inspection": index.inspection_id(asset_id)})
    except SessionLost:
        raise
    except (InspectionClosed, InspectionLocked, InspectionError, UploadNotAllowed):
        raise
    except Exception:  # red caída u otro fallo: mensaje legible, sin texto crudo (podría llevar tokens)
        raise InspectionError(GENERIC_TEXT) from None
    insp = data["id"]
    if index.inspection_id(asset_id) != insp:
        index.set_inspection(asset_id, insp)
        index.save()
    return insp


def save_position(client, inspection_id: str, lat: float, lon: float, source: str) -> None:
    _rpc(client, "desktop_save_position", {"p_inspection": inspection_id, "p_lat": lat,
                                           "p_lon": lon, "p_source": source})


def close_inspection(client, inspection_id: str) -> None:
    _rpc(client, "desktop_close_inspection", {"p_inspection": inspection_id})
