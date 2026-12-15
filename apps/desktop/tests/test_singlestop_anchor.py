import pytest

from nexus_desktop.singlestop.anchor import (
    AnchorError,
    anchored_radii,
    length_error_pct,
    row_to_s,
)

S = [0.0, 10.0, 20.0, 30.0, 40.0]
L = 82.0
FALLBACK = [1.5, None, 3.0, None, 5.0]


def test_dos_anclas():
    radii, level = anchored_radii(S, L, FALLBACK, -1.0, 81.0)
    assert level == "high"
    assert radii == pytest.approx([1, 11, 21, 31, 41])


def test_dos_anclas_gps_estirado():
    radii, level = anchored_radii(S, L, FALLBACK, -1.0, 83.0)
    assert level == "high"
    assert radii == pytest.approx([L * (s + 1) / 84 for s in S])


def test_solo_raiz():
    radii, level = anchored_radii(S, L, FALLBACK, -1.0, None)
    assert level == "medium"
    assert radii == pytest.approx([1, 11, 21, 31, 41])


def test_solo_punta():
    radii, level = anchored_radii(S, L, FALLBACK, None, 81.0)
    assert level == "medium"
    assert radii == pytest.approx([L - (81 - s) for s in S])


def test_ninguna_ancla_devuelve_fallback():
    radii, level = anchored_radii(S, L, FALLBACK, None, None)
    assert level == "low"
    assert radii == FALLBACK


def test_recorte_a_rango():
    radii, _ = anchored_radii([-5.0, 100.0], L, [None, None], 0.0, 82.0)
    assert radii == [0.0, L]


def test_punta_antes_que_raiz():
    with pytest.raises(AnchorError):
        anchored_radii(S, L, FALLBACK, 81.0, -1.0)
    with pytest.raises(AnchorError):
        anchored_radii(S, L, FALLBACK, 10.0, 10.0)


def test_diferencia_del_25_por_ciento():
    with pytest.raises(AnchorError):
        anchored_radii(S, L, FALLBACK, 0.0, L * 1.25)


def test_row_to_s_interpola_y_extrapola():
    rows, s = [100.0, 200.0, 300.0], [0.0, 5.0, 10.0]
    assert row_to_s(rows, s, 250) == pytest.approx(7.5)
    assert row_to_s(rows, s, 400) == pytest.approx(15)
    assert row_to_s(rows, s, 0) == pytest.approx(-5)


def test_row_to_s_filas_decrecientes():
    rows, s = [300.0, 200.0, 100.0], [0.0, 5.0, 10.0]
    assert row_to_s(rows, s, 250) == pytest.approx(2.5)
    assert row_to_s(rows, s, 50) == pytest.approx(12.5)


def test_row_to_s_errores():
    with pytest.raises(AnchorError):
        row_to_s([100.0], [0.0], 100.0)
    # filas repetidas: se omite el duplicado; con menos de 2 puntos falla
    with pytest.raises(AnchorError):
        row_to_s([100.0, 100.0], [0.0, 5.0], 100.0)
    assert row_to_s([100.0, 100.0, 200.0], [0.0, 1.0, 5.0], 150.0) == pytest.approx(2.5)
    with pytest.raises(AnchorError):
        row_to_s([100.0, 200.0], [5.0, 5.0], 150.0)


def test_row_to_s_nan():
    with pytest.raises(AnchorError):
        row_to_s([100.0, 200.0], [0.0, 5.0], float("nan"))
    with pytest.raises(AnchorError):
        row_to_s([100.0, float("nan"), 300.0], [0.0, 5.0, 10.0], 150.0)
    with pytest.raises(AnchorError):
        row_to_s([100.0, 200.0, 300.0], [0.0, float("nan"), 10.0], 150.0)


def test_row_to_s_filas_casi_duplicadas():
    v = row_to_s([100.0, 100.001, 300.0], [0.0, 5.0, 10.0], 320.0)
    assert v == pytest.approx(11.0)


def test_row_to_s_s_no_monotona():
    rows, s = [100.0, 200.0, 300.0, 400.0], [0.0, 12.0, 8.0, 30.0]
    assert row_to_s(rows, s, 250.0) == pytest.approx(16.5)


def test_anchored_radii_nan_y_longitud():
    nan = float("nan")
    with pytest.raises(AnchorError):
        anchored_radii(S, L, FALLBACK, nan, 81.0)
    with pytest.raises(AnchorError):
        anchored_radii(S, L, FALLBACK, -1.0, nan)
    with pytest.raises(AnchorError):
        anchored_radii([0.0, nan], L, [None, None], -1.0, 81.0)
    with pytest.raises(AnchorError):
        anchored_radii(S, 0.0, FALLBACK, -1.0, 81.0)


def test_length_error_pct():
    assert length_error_pct(0, 82.82, 82) == pytest.approx(1.0)
