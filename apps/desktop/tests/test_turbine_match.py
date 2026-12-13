from pathlib import Path

from nexus_desktop.domain.turbine_match import Match, detect_turbine
from nexus_desktop.nexus.projects import Asset


def _a(id_, name, site=""):
    return Asset(id=id_, name=name, status_hint=None, site_name=site)


def test_detect_exact_name():
    m = detect_turbine(Path("Parque/WTG01"), "", [_a("1", "WTG-01"), _a("2", "WTG-02")])
    assert m.asset.id == "1" and m.reason == "por nombre de carpeta"


def test_detect_by_number_ignores_zeros():
    m = detect_turbine(Path("Parque/WTG1"), "", [_a("1", "WTG-01"), _a("2", "WTG-02")])
    assert m.asset.id == "1" and m.reason == "por número de turbina"


def test_detect_disambiguates_by_park_folder():
    assets = [_a("n", "WTG-01", "Parque Norte"), _a("s", "WTG-01", "Parque Sur")]
    m = detect_turbine(Path("Parque Sur/WTG01"), "", assets)
    assert m.asset.id == "s" and m.reason == "por nombre de carpeta y parque"


def test_detect_uses_label_when_folder_fails():
    m = detect_turbine(Path("Parque/xyz"), "WTG-02", [_a("1", "WTG-01"), _a("2", "WTG-02")])
    assert m.asset.id == "2" and m.reason == "por nombre de carpeta"


def test_detect_ambiguous_number_selects_nothing():
    assets = [_a("n", "WTG-01", "Parque Norte"), _a("s", "WTG-01", "Parque Sur")]
    m = detect_turbine(Path("Otro/WTG01"), "", assets)
    assert m == Match(None, "")


def test_detect_no_match():
    assert detect_turbine(Path("P/Torre"), "", [_a("1", "WTG-01")]) == Match(None, "")
