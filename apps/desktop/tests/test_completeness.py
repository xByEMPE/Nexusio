from pathlib import Path

from nexus_desktop.domain.completeness import missing_sections, missing_text
from nexus_desktop.domain.wtg_folder import WtgFolder

P = [Path("x.jpg")]
FULL = {f: P for f in ("LE", "TE", "PS", "SS")}


def test_missing_sections_all_present():
    w = WtgFolder(path=Path("w"), blades={"A": FULL, "B": FULL, "C": FULL})
    assert missing_sections(w, ["A", "B", "C"]) == []


def test_missing_sections_reports_faces():
    w = WtgFolder(path=Path("w"), blades={"A": FULL, "B": {"LE": P, "TE": P}, "C": FULL})
    assert missing_sections(w, ["A", "B", "C"]) == ["B-PS", "B-SS"]


def test_missing_sections_respects_required():
    w = WtgFolder(path=Path("w"), blades={"A": FULL})
    assert missing_sections(w, ["A"]) == []


def test_missing_text():
    assert missing_text(["B-PS", "B-SS", "C-LE", "C-TE", "C-PS", "C-SS"]) == (
        "No se puede continuar: faltan secciones de palas requeridas: pala B (PS, SS) · "
        "pala C (LE, TE, PS, SS). Todas las palas requeridas deben tener sus 4 caras (LE, TE, PS, SS)."
    )
