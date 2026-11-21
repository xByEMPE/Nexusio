"""Sesión de acceso avanzado: solo en memoria. Se cierra al volver al Inicio o al cerrar la app.

El limitador de intentos NO se reinicia al cerrar la sesión (si no, volver al Inicio saltaría la
espera); solo vive lo que dure el proceso.
"""
from __future__ import annotations

from nexus_desktop.advanced.gate import Gate


class AdvancedSession:
    def __init__(self, gate: Gate | None = None) -> None:
        self.gate = gate or Gate()
        self.unlocked = False

    def unlock(self) -> None:
        self.unlocked = True

    def lock(self) -> None:
        self.unlocked = False
