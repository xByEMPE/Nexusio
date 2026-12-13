"""Máquina completa: toda pala requerida con sus 4 caras."""
from __future__ import annotations

from typing import Iterable

from .wtg_folder import BLADES, FACES, WtgFolder


def missing_sections(wtg: WtgFolder, required: Iterable[str]) -> list[str]:
    req = set(required)
    return [
        f"{b}-{f}"
        for b in BLADES if b in req
        for f in FACES if not wtg.blades.get(b, {}).get(f)
    ]


def missing_text(missing: list[str]) -> str:
    by_blade: dict[str, list[str]] = {}
    for item in missing:
        blade, face = item.split("-", 1)
        by_blade.setdefault(blade, []).append(face)
    parts = " · ".join(f"pala {b} ({', '.join(fs)})" for b, fs in by_blade.items())
    return (
        f"No se puede continuar: faltan secciones de palas requeridas: {parts}. "
        "Todas las palas requeridas deben tener sus 4 caras (LE, TE, PS, SS)."
    )
