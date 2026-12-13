"""Detección de la máquina (activo) a partir de la carpeta de la turbina."""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from ..nexus.projects import Asset


@dataclass(frozen=True)
class Match:
    asset: Asset | None
    reason: str


def _norm(name: str) -> str:
    return "".join(c for c in name.casefold() if c.isalnum())


def _groups(text: str) -> list[int]:
    return [int(g) for g in re.findall(r"\d+", text)]


def _asset_number(name: str) -> int | None:
    g = _groups(name)
    return g[-1] if g else None


def _candidates(folder: Path, label: str, assets: list[Asset]) -> tuple[list[Asset], str]:
    """Por nombre (carpeta y luego etiqueta) o, si no hay, por número de turbina."""
    for text in (folder.name, label):
        key = _norm(text)
        cands = [a for a in assets if key and _norm(a.name) == key]
        if cands:
            return cands, "por nombre de carpeta"
    nums = set(_groups(folder.name)) | set(_groups(label))
    return [a for a in assets if _asset_number(a.name) in nums], "por número de turbina"


def detect_turbine(folder: Path, label: str, assets: list[Asset]) -> Match:
    """Máquina propuesta para la carpeta. Si la carpeta que la contiene se llama como un parque del
    proyecto (normalizado), solo se buscan máquinas de ese parque: nunca se propone una de otro,
    aunque sea la única candidata."""
    folder = Path(folder)
    park = _norm(folder.parent.name)
    if park and any(_norm(a.site_name) == park for a in assets):
        cands, reason = _candidates(folder, label, [a for a in assets if _norm(a.site_name) == park])
        if len(_candidates(folder, label, assets)[0]) > len(cands):  # el parque descartó otras
            reason += " y parque"
    else:
        cands, reason = _candidates(folder, label, assets)
    if len(cands) == 1:
        return Match(cands[0], reason)
    return Match(None, "")
