"""Registro de la subida a Hermes: entradas con nivel y hora, archivo persistente por sesión y
redacción de secretos (módulo sin Tk; las pantallas leen `entries`).

Los secretos (contraseña, token) se ocultan de DOS formas: por patrones (`applog.redact`:
Authorization/Bearer, password=, access_token, JWT…) y por VALOR EXACTO (`Scrubber.add`), de modo
que aunque un servidor devuelva la contraseña o el token dentro de un cuerpo de error, no llegan
ni a la pantalla ni al archivo.
"""
from __future__ import annotations

import logging
import threading
import traceback
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Iterable

from nexus_desktop import applog

LEVELS = ("info", "success", "warning", "error")
LEVEL_LABELS = {"info": "INFO", "success": "ÉXITO", "warning": "AVISO", "error": "ERROR"}
_PY_LEVELS = {"info": logging.INFO, "success": logging.INFO, "warning": logging.WARNING, "error": logging.ERROR}
MIN_SECRET_LEN = 4

log = logging.getLogger(__name__)


class Scrubber:
    """Oculta valores secretos exactos además de los patrones de `applog.redact`."""

    def __init__(self) -> None:
        self._secrets: set[str] = set()
        self._lock = threading.Lock()

    def add(self, *values: str | None) -> None:
        with self._lock:
            for v in values:
                if v and len(v) >= MIN_SECRET_LEN:
                    self._secrets.add(v)

    def clear(self) -> None:
        with self._lock:
            self._secrets.clear()

    def __call__(self, text: str) -> str:
        with self._lock:
            secrets = sorted(self._secrets, key=len, reverse=True)
        for secret in secrets:
            text = text.replace(secret, applog.REDACTED)
        return applog.redact(text)


@dataclass(frozen=True)
class LogEntry:
    ts: datetime
    level: str
    message: str

    def line(self) -> str:
        return f"{self.ts:%H:%M:%S} {LEVEL_LABELS.get(self.level, self.level.upper()):<5} {self.message}"


class UploadLog:
    """Entradas en memoria (para el panel) y, si se puede, en un archivo de la carpeta de datos
    (`logs/hermes-AAAAMMDD-HHMMSS.log`), una sesión por archivo. Seguro entre hilos."""

    def __init__(self, directory: Path | None = None, scrubber: Scrubber | None = None,
                 clock=datetime.now) -> None:
        self.scrub = scrubber or Scrubber()
        self._clock = clock
        self._dir = directory
        self._lock = threading.Lock()
        self.entries: list[LogEntry] = []
        self.path: Path | None = None
        self._file_failed = False
        self._started = clock()

    def _directory(self) -> Path:
        return self._dir if self._dir is not None else applog.default_log_dir()

    def _write(self, text: str) -> None:
        if self._file_failed:
            return
        try:
            if self.path is None:
                directory = self._directory()
                directory.mkdir(parents=True, exist_ok=True)
                self.path = directory / f"hermes-{self._started:%Y%m%d-%H%M%S}.log"
            with open(self.path, "a", encoding="utf-8") as f:
                f.write(text + "\n")
        except OSError as exc:
            self._file_failed = True
            self.entries.append(LogEntry(self._clock(), "warning",
                                         f"No se pudo escribir el archivo de registro ({type(exc).__name__}); "
                                         "el registro de esta sesión solo queda en pantalla."))

    def add(self, level: str, message: str, exc: BaseException | None = None) -> LogEntry:
        """Agrega una entrada (ya sin secretos). Con `exc`, añade la excepción completa (traza)."""
        level = level if level in LEVELS else "info"
        text = self.scrub(message)
        if exc is not None:
            trace = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)).rstrip()
            text = f"{text}\n{self.scrub(trace)}"
        entry = LogEntry(self._clock(), level, text)
        with self._lock:
            self.entries.append(entry)
            self._write(entry.line())
        log.log(_PY_LEVELS[level], "Hermes: %s", text.splitlines()[0] if text else "")  # resumen en el log general
        return entry

    def text(self, levels: Iterable[str] | None = None) -> str:
        allowed = set(levels) if levels is not None else set(LEVELS)
        with self._lock:
            return "\n".join(e.line() for e in self.entries if e.level in allowed)

    def save_to(self, path: Path, levels: Iterable[str] | None = None) -> None:
        Path(path).write_text(self.text(levels) + "\n", encoding="utf-8")
