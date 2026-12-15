"""Pruebas de la proyección píxel → plano de la pala (mismas fórmulas que el portal)."""
import json
import math
from pathlib import Path

import pytest

from nexus_desktop.singlestop.projection import pixel_to_blade

VECTORS = json.loads((Path(__file__).parent / "data" / "blade-projection-vectors.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("v", VECTORS, ids=lambda v: f"{v['x']},{v['y']},{v['alpha']},{v['phi']}")
def test_reproduces_the_shared_vectors(v):
    got = pixel_to_blade(v["x"], v["y"], v["alpha"], v["phi"], v["focal_px"], v["gsd"])
    assert got is not None
    assert got[0] == pytest.approx(v["long_mm"], abs=0.01)
    assert got[1] == pytest.approx(v["trans_mm"], abs=0.01)
    assert got[1] >= 0


@pytest.mark.parametrize("args", [
    (0, 0, 0, 90, 1000, 0),                       # gsd 0
    (0, 0, 0, 90, 1000, -1),                      # gsd negativo
    (float("nan"), 0, 0, 90, 1000, 1),
    (0, float("inf"), 0, 90, 1000, 1),
    (0, 0, float("nan"), 90, 1000, 1),
    (0, 0, 0, float("nan"), 1000, 1),
    (0, 0, 0, 90, float("inf"), 1),
    (0, 0, 0, 90, 1000, float("nan")),
])
def test_invalid_inputs_have_no_measure(args):
    assert pixel_to_blade(*args) is None


def test_ray_parallel_to_the_blade_plane_has_no_measure():
    # φ = 30°: el plano de la pala se ve muy de canto; un píxel muy arriba da un rayo paralelo o
    # que corta el plano por detrás de la cámara -> sin medida, nunca infinito ni NaN
    assert pixel_to_blade(0, -100_000, 0, 30, 1000, 1) is None


def test_ray_almost_parallel_to_the_blade_plane_has_no_measure():
    # φ = 10°: con ρ·n < 0,1·|ρ| el rayo es casi paralelo al plano (misma regla que el portal)
    assert pixel_to_blade(0, -170, 0, 10, 1000, 1) is None
    got = pixel_to_blade(0, 0, 0, 10, 1000, 1)
    assert got is not None and all(math.isfinite(v) for v in got)


@pytest.mark.parametrize("focal", [0, -5])
def test_focal_not_positive_has_no_measure(focal):
    assert pixel_to_blade(0, 0, 0, 90, focal, 1) is None
    assert pixel_to_blade(10, -20, 30, 80, focal, 1) is None
