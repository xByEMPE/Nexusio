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


def detect_turbine(folder: Path, label: str, assets: list[Asset]) -> Match:
    folder = Path(folder)
    reason = "por nombre de carpeta"
    cands: list[Asset] = []
    for text in (folder.name, label):
        key = _norm(text)
        cands = [a for a in assets if key and _norm(a.name) == key]
        if cands:
            break
    if not cands:
        reason = "por número de turbina"
        nums = set(_groups(folder.name)) | set(_groups(label))
        cands = [a for a in assets if _asset_number(a.name) in nums]
    if len(cands) > 1:
        park = _norm(folder.parent.name)
        same = [a for a in cands if park and _norm(a.site_name) == park]
        if len(same) == 1:
            cands, reason = same, reason + " y parque"
    if len(cands) == 1:
        return Match(cands[0], reason)
    return Match(None, "")
