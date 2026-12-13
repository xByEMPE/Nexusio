"""Jornada y «Subir todas»: el resultado de cada subida y el recorrido de las máquinas.

`outcome()` clasifica cómo terminó la subida de una máquina (la usan la pantalla de subida y
«Subir todas»). `upload_all()` sube una máquina tras otra con un `upload_one` inyectado (la
pantalla le pasa el flujo real; las pruebas, uno falso) y deja la jornada al día: la subida
completa sale de la jornada, su archivo queda como subido y la máquina como cerrada en la lista
guardada; las demás quedan con su estado. No usa Tk: la pantalla lo corre en un hilo de trabajo.
"""
from __future__ import annotations

import logging
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from nexus_desktop.nexus.projects import (InspectionClosed, InspectionDeleting, InspectionLocked,
                                          UploadNotAllowed)
from nexus_desktop.nexus.upload import StorageForbidden
from nexus_desktop.nexus.uploader import UploadReport
from nexus_desktop.storage import pending, project_cache, ready

log = logging.getLogger(__name__)

UPLOADED_TEXT = "Subida"
MACHINE_GONE_TEXT = ("La máquina ya no está en la lista del proyecto; descarga la lista de nuevo o vuelve a "
                     "importar la carpeta.")
# Detienen «Subir todas» (la cuenta ya no puede cargar, o se cortó la conexión): las siguientes
# quedan como estaban. Las demás son de esa máquina y se sigue con la próxima.
STOP = frozenset({"not_allowed", "interrupted"})


class MachineGone(Exception):
    """La máquina de la entrada ya no está en la lista guardada del proyecto."""

    def __init__(self, text: str = MACHINE_GONE_TEXT):
        super().__init__(text)


def outcome(report: UploadReport | None, exc: BaseException | None) -> str | None:
    """Estado de la jornada tras subir una máquina; None: completa (y cerrada en NEXUS)."""
    if exc is not None:
        if isinstance(exc, InspectionClosed):
            return "closed"
        if isinstance(exc, UploadNotAllowed):
            return "not_allowed"
        if isinstance(exc, InspectionLocked):
            return "approved"  # terminal: ya aprobada en NEXUS
        if isinstance(exc, (StorageForbidden, InspectionDeleting)):
            return "blocked"  # terminal: sin permiso en Storage o en eliminación
        if isinstance(exc, (ready.ReadyError, MachineGone)):
            return "errors"  # problema de los datos de esa máquina: se sigue con la próxima
        return "interrupted"  # transitorio (red, sesión, disco): se detiene y se reintenta
    if report is None:
        return "interrupted"
    codes = {e.get("code") for e in report.errors}
    if "inspection_deleting" in codes:
        return "blocked"
    if "inspection_incomplete" in codes:
        return "incomplete"
    if report.errors:
        return "errors"
    if report.cancelled:
        return "cancelled"
    if report.skipped.get("local_files"):  # algunas fotos no se subieron: no se olvida
        return "partial"
    if report.retryable_warnings:  # la posición o el cierre no se guardaron (red): no está cerrada
        return "interrupted"
    return None


@dataclass
class BatchResult:
    folder: str
    asset: str
    status: str | None  # None: subida completa
    message: str


def workday_entries(owner: str) -> list[pending.PendingUpload]:
    """Las máquinas de la jornada de `owner` que «Subir todas» sube: con proyecto y máquina
    elegidos, con sus datos guardados en la carpeta y sin estado terminal (en eliminación o aprobada)."""
    owner = owner.casefold()
    if not owner:
        return []
    return [e for e in pending.load()
            if e.user == owner and e.project_id and e.asset_id and e.status not in pending.TERMINAL_STATUSES
            and ready.find_file(Path(e.folder)) is not None]


def upload_all(entries: list[pending.PendingUpload], upload_one: Callable[[pending.PendingUpload], UploadReport],
               on_result: Callable[[BatchResult], None], cancel: threading.Event) -> list[BatchResult]:
    """Sube las máquinas en orden. `on_result` recibe el resultado de cada una al terminarla
    (desde el hilo que llama). Se detiene con `cancel`, con `not_allowed` y con `interrupted`."""
    results: list[BatchResult] = []
    for entry in entries:
        if cancel.is_set():
            break
        _save(entry, "in_progress")
        report, exc = None, None
        try:
            report = upload_one(entry)
        except Exception as error:  # se clasifica; la pantalla muestra un texto legible
            exc = error
        status = outcome(report, exc)
        if status is None:
            _finish(entry)
        else:
            _save(entry, status)
        result = BatchResult(entry.folder, entry.asset, status, _message(status, exc))
        results.append(result)
        on_result(result)
        if status in STOP:
            break
    return results


def _message(status: str | None, exc: BaseException | None) -> str:
    """Texto del resultado de una máquina: el de su estado o, si se sabe, la causa legible."""
    if status is None:
        return UPLOADED_TEXT
    if isinstance(exc, (ready.ReadyError, MachineGone)):
        return str(exc)
    return pending.status_text(status)


def _save(entry: pending.PendingUpload, status: str) -> None:
    """Un fallo al escribir la jornada no detiene la subida: la lista solo es una ayuda."""
    try:
        pending.save_status(Path(entry.folder), entry.project, entry.asset, status,
                            project_id=entry.project_id, asset_id=entry.asset_id, user=entry.user)
    except OSError as error:
        log.warning("No se pudo guardar el estado de la jornada (%s)", type(error).__name__)


def _finish(entry: pending.PendingUpload) -> None:
    """Subida completa: sale de la jornada, su archivo queda como subido y la máquina, cerrada en
    la lista guardada (ya no se ofrece al importar)."""
    folder = Path(entry.folder)
    try:
        pending.remove(folder)
    except OSError as error:
        log.warning("No se pudo quitar la máquina subida de la jornada (%s)", type(error).__name__)
    ready.mark_uploaded(folder)
    if entry.user and entry.project_id and entry.asset_id:
        try:
            project_cache.mark_closed(entry.user, entry.project_id, entry.asset_id)
        except OSError as error:
            log.warning("No se pudo marcar la máquina como cerrada en la lista (%s)", type(error).__name__)
