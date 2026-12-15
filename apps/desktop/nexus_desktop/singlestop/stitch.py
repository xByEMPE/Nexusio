"""Unión de una cara Single Stop: giro, colocación, ajuste fino, recorte y relleno (puro, sin E/S)."""
from __future__ import annotations

from dataclasses import dataclass, replace

import cv2
import numpy as np

from nexus_desktop.singlestop.geometry import rotate_offsets

FINE_MAX_SHIFT_PX = 40          # tope del ajuste fino, en píxeles de la foto reducida
FINE_MIN_SCORE = 0.5
BAND_MARGIN = 0.15              # margen a cada lado de la pala al recortar, como fracción del ancho de la banda

FINE_SEARCH_PX = 3 * FINE_MAX_SHIFT_PX   # se busca más allá del tope para saber si el mejor encaje está fuera
FINE_MIN_MARGIN = 0.05          # ventaja mínima del mejor encaje sobre el siguiente (si no, ambiguo)
FINE_SMALL_PX = 3               # correcciones hasta aquí no se verifican más (inofensivas aunque fallen)
FINE_AGREEMENT_RATIO = 0.5      # tras corregir, la diferencia de píxeles debe bajar al menos a la mitad
PEAK_RADIUS_PX = 12             # entorno del mejor encaje que no cuenta como «siguiente»
MIN_COMMON_FRACTION = 0.1       # zona común válida mínima, como fracción de la foto: si no, no hay qué comparar
MIN_OVERLAP_PX = 16             # zona común mínima (alto y ancho) para intentar el ajuste fino
VALID_LEVEL = 250               # nivel de la máscara girada a partir del cual el píxel no se mezcla con el borde
BAND_MIN_FRACTION = 0.05        # columnas con menos pala que esta fracción del máximo no cuentan como banda
_FLAT_STD = 1e-3                # gradiente casi nulo: zona lisa, sin nada que comparar


@dataclass
class FaceStrip:
    image: np.ndarray                    # BGR, punta arriba
    centers: list[tuple[float, float]]   # (x, y) del centro de cada foto en `image`, en el orden de entrada
    angle_deg: float
    fine_applied: list[bool]             # por unión entre fotos vecinas (n-1)
    warnings: list[str]


def _rotation(shape: tuple[int, ...], angle_deg: float) -> tuple[np.ndarray, int, int]:
    """Matriz de giro alrededor del centro con el lienzo ampliado -> (matriz, ancho, alto)."""
    h, w = shape[:2]
    cx, cy = (w - 1) / 2.0, (h - 1) / 2.0
    m = cv2.getRotationMatrix2D((cx, cy), angle_deg, 1.0)
    c, s = abs(m[0, 0]), abs(m[0, 1])
    nw, nh = int(round(w * c + h * s)), int(round(w * s + h * c))
    m[0, 2] += (nw - 1) / 2.0 - cx
    m[1, 2] += (nh - 1) / 2.0 - cy
    return m, nw, nh


def rotate_image(img: np.ndarray, angle_deg: float) -> tuple[np.ndarray, np.ndarray]:
    """Gira la foto `angle_deg` ampliando el lienzo -> (imagen girada, máscara válida 0/255)."""
    m, nw, nh = _rotation(img.shape, angle_deg)
    out = cv2.warpAffine(img, m, (nw, nh), flags=cv2.INTER_LINEAR,
                         borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    ones = np.full(img.shape[:2], 255, np.uint8)
    valid = cv2.warpAffine(ones, m, (nw, nh), flags=cv2.INTER_LINEAR,
                           borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    return out, np.where(valid >= VALID_LEVEL, 255, 0).astype(np.uint8)


def _rotate_mask(mask: np.ndarray, angle_deg: float) -> np.ndarray:
    """Gira una máscara de pala igual que su foto -> booleana."""
    m, nw, nh = _rotation(mask.shape, angle_deg)
    src = np.where(mask > 0, 255, 0).astype(np.uint8)
    out = cv2.warpAffine(src, m, (nw, nh), flags=cv2.INTER_LINEAR,
                         borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    return out > 127


def _gray(img: np.ndarray) -> np.ndarray:
    return (img if img.ndim == 2 else cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)).astype(np.float32)


def _gradient(img: np.ndarray, valid: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Magnitud del gradiente (Sobel) en gris y máscara (0/1) de los píxeles que cuentan.

    `valid` marca la parte de la foto que existe (máscara de `rotate_image`). Junto al vacío
    del giro el gradiente es el borde de la foto, no la pala: se descarta con un margen.
    """
    gray = cv2.GaussianBlur(_gray(img), (5, 5), 1.0)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    mag = cv2.magnitude(gx, gy)
    keep = (valid > 0).astype(np.uint8)
    if not keep.all():
        keep = cv2.erode(keep, np.ones((9, 9), np.uint8), borderType=cv2.BORDER_CONSTANT, borderValue=1)
    keep = keep.astype(np.float32)
    return mag * keep, keep


def refine_shift(prev: np.ndarray, cur: np.ndarray,
                 expected: tuple[float, float]) -> tuple[float, float] | None:
    """Corrige la posición (dx, dy) de `cur` respecto a `prev` comparando el gradiente de la zona común.

    Sin máscaras, el vacío de una foto girada se reconoce como negro puro (una sombra negra
    también se descarta: se pierde detalle, nunca se inventa un encaje). `stitch_face` usa en
    su lugar las máscaras válidas de `rotate_image` (ver `_refine_shift`).
    """
    return _refine_shift(prev, cur, expected, _non_black(prev), _non_black(cur))


def _non_black(img: np.ndarray) -> np.ndarray:
    return (img.max(axis=2) if img.ndim == 3 else img) > 0


def _refine_shift(prev: np.ndarray, cur: np.ndarray, expected: tuple[float, float],
                  prev_valid: np.ndarray, cur_valid: np.ndarray) -> tuple[float, float] | None:
    """`refine_shift` contando solo los píxeles válidos de las dos fotos.

    La plantilla es la zona común en la posición esperada, limitada a los píxeles válidos en
    las dos fotos: las esquinas vacías del giro no diluyen la puntuación. Acepta correcciones
    de menos de `FINE_MAX_SHIFT_PX`, pero busca hasta `FINE_SEARCH_PX`: si el mejor encaje queda
    en el tope o más allá, la posición verdadera puede estar fuera y se devuelve None. También
    None si la zona común es demasiado pequeña o lisa, si la mejor puntuación no llega a
    `FINE_MIN_SCORE` o si otro encaje lejano queda a menos de `FINE_MIN_MARGIN` (marcas
    repetidas, bordes de la pala que encajan a cualquier altura). Una corrección de más de
    `FINE_SMALL_PX` además debe superar en ese margen a la puntuación sin corregir y reducir la
    diferencia de gris a `FINE_AGREEMENT_RATIO` de la que había.
    """
    ex, ey = int(round(expected[0])), int(round(expected[1]))
    gp, vp = _gradient(prev, prev_valid)
    gc, vc = _gradient(cur, cur_valid)
    hp, wp = gp.shape
    hc, wc = gc.shape
    # zona común en coordenadas de `prev`
    x0, x1 = max(0, ex), min(wp, ex + wc)
    y0, y1 = max(0, ey), min(hp, ey + hc)
    if x1 - x0 < MIN_OVERLAP_PX or y1 - y0 < MIN_OVERLAP_PX:
        return None
    tpl = np.ascontiguousarray(gc[y0 - ey:y1 - ey, x0 - ex:x1 - ex])
    common = np.ascontiguousarray(vc[y0 - ey:y1 - ey, x0 - ex:x1 - ex] * vp[y0:y1, x0:x1])
    if common.sum() < max(MIN_OVERLAP_PX ** 2, MIN_COMMON_FRACTION * vc.sum()) \
            or float(tpl[common > 0].std()) < _FLAT_STD:
        return None
    r = FINE_SEARCH_PX
    # fuera de `prev` no hay gradiente: relleno a cero para poder buscar ±r
    padded = cv2.copyMakeBorder(gp, r, r, r, r, cv2.BORDER_CONSTANT, value=0)
    search = np.ascontiguousarray(padded[y0:y1 + 2 * r, x0:x1 + 2 * r])
    score = np.nan_to_num(cv2.matchTemplate(search, tpl, cv2.TM_CCOEFF_NORMED, mask=common),
                          nan=-1.0, posinf=-1.0, neginf=-1.0)
    # con varianza casi nula (relleno, zonas lisas) la máscara da valores fuera de [-1, 1]
    score[np.abs(score) > 1.0 + 1e-3] = -1.0
    best = int(np.argmax(score))
    by, bx = divmod(best, score.shape[1])
    top = float(score.flat[best])
    # segundo encaje fuera del entorno del mejor: si se le acerca, la posición es ambigua
    others = score.copy()
    others[max(0, by - PEAK_RADIUS_PX):by + PEAK_RADIUS_PX + 1,
           max(0, bx - PEAK_RADIUS_PX):bx + PEAK_RADIUS_PX + 1] = -1.0
    cx, cy = bx - r, by - r
    cap = FINE_MAX_SHIFT_PX
    if top < FINE_MIN_SCORE or abs(cx) >= cap or abs(cy) >= cap \
            or top - float(others.max()) < FINE_MIN_MARGIN:
        return None
    if max(abs(cx), abs(cy)) > FINE_SMALL_PX:
        # una corrección de verdad encaja claramente mejor que la geometría y hace coincidir los
        # píxeles; un falso encaje en marcas repetidas coincide en las marcas, no en el resto
        if top - float(score[r, r]) < FINE_MIN_MARGIN:
            return None
        if not _pixels_agree_better(prev, cur, vp, vc, (ex, ey), (ex + cx, ey + cy)):
            return None
    return float(ex + cx), float(ey + cy)


def _prev_under_cur(prev_gray: np.ndarray, prev_valid: np.ndarray, shape: tuple[int, int],
                    dx: int, dy: int) -> tuple[np.ndarray, np.ndarray]:
    """Gris de `prev` bajo cada píxel de `cur` colocada en (dx, dy), y dónde existe."""
    hp, wp = prev_gray.shape
    hc, wc = shape
    out = np.zeros(shape, np.float32)
    ok = np.zeros(shape, bool)
    x0, x1 = max(0, dx), min(wp, dx + wc)
    y0, y1 = max(0, dy), min(hp, dy + hc)
    if x1 > x0 and y1 > y0:
        out[y0 - dy:y1 - dy, x0 - dx:x1 - dx] = prev_gray[y0:y1, x0:x1]
        ok[y0 - dy:y1 - dy, x0 - dx:x1 - dx] = prev_valid[y0:y1, x0:x1] > 0
    return out, ok


def _pixels_agree_better(prev: np.ndarray, cur: np.ndarray, prev_valid: np.ndarray, cur_valid: np.ndarray,
                         before: tuple[int, int], after: tuple[int, int]) -> bool:
    """¿La corrección reduce claramente la diferencia de gris?

    Se compara sobre los mismos píxeles de `cur`: los que tienen `prev` debajo en las dos
    posiciones. Así una zona común distinta (p. ej. solo pala lisa) no finge un buen encaje.
    """
    pg, cg = _gray(prev), _gray(cur)
    a, a_ok = _prev_under_cur(pg, prev_valid, cg.shape, *before)
    b, b_ok = _prev_under_cur(pg, prev_valid, cg.shape, *after)
    both = (cur_valid > 0) & a_ok & b_ok
    if both.sum() < MIN_OVERLAP_PX ** 2:
        return False
    diff_before = float(np.abs(a - cg)[both].mean())
    diff_after = float(np.abs(b - cg)[both].mean())
    return diff_after <= FINE_AGREEMENT_RATIO * diff_before


def _band_columns(blade: np.ndarray) -> tuple[int, int] | None:
    """Columnas [x0, x1) que contienen la pala más el margen, o None si no hay pala."""
    counts = blade.sum(axis=0)
    if counts.max() <= 0:
        return None
    cols = np.flatnonzero(counts >= max(1.0, BAND_MIN_FRACTION * counts.max()))
    lo, hi = int(cols[0]), int(cols[-1]) + 1
    margin = int(round(BAND_MARGIN * (hi - lo)))
    return max(0, lo - margin), min(blade.shape[1], hi + margin)


def stitch_face(images: list[np.ndarray], offsets: np.ndarray, angle_deg: float,
                masks: list[np.ndarray | None] | None = None, fine: bool = True) -> FaceStrip:
    """Une las fotos de una cara en una tira vertical con la punta arriba.

    `offsets` son las posiciones de `geometry.image_offsets` (foto sin girar); `masks`, si se
    dan, la máscara de pala de cada foto (o None) para recortar a la banda de la pala.
    """
    n = len(images)
    offsets = np.asarray(offsets, dtype=float).reshape(-1, 2)
    if n == 0:
        raise ValueError("no hay fotos que unir")
    if len(offsets) != n:
        raise ValueError(f"{n} fotos y {len(offsets)} desplazamientos")
    if masks is not None and len(masks) != n:
        raise ValueError(f"{n} fotos y {len(masks)} máscaras")
    for i, (img, m) in enumerate(zip(images, masks or [None] * n)):
        if m is not None and m.shape[:2] != img.shape[:2]:
            raise ValueError(f"la máscara de la foto {i + 1} mide {m.shape[1]}×{m.shape[0]} "
                             f"y la foto {img.shape[1]}×{img.shape[0]}")

    # 1. giro de fotos y desplazamientos
    rotated = [rotate_image(img, angle_deg) for img in images]
    ro = rotate_offsets(offsets, angle_deg)
    half = np.array([((r.shape[1] - 1) / 2.0, (r.shape[0] - 1) / 2.0) for r, _ in rotated])

    # 2. ajuste fino por pares vecinos; las correcciones se acumulan a lo largo de la cara
    corner = ro - half                      # esquina superior izquierda de cada foto girada
    fine_applied: list[bool] = []
    warnings: list[str] = []
    for k in range(n - 1):
        expected = (ro[k + 1] - ro[k]) + half[k] - half[k + 1]   # esquina de k+1 respecto a la de k
        shift = _refine_shift(rotated[k][0], rotated[k + 1][0], (float(expected[0]), float(expected[1])),
                              rotated[k][1], rotated[k + 1][1]) if fine else None
        fine_applied.append(shift is not None)
        corner[k + 1] = corner[k] + (np.array(shift) if shift is not None else expected)
    failed = fine_applied.count(False)
    if fine and failed * 2 > n - 1:
        warnings.append(f"ajuste fino no aplicado en {failed} de {n - 1} uniones")

    # 3. lienzo: en cada píxel manda la foto con el centro más cerca en vertical
    tl = np.floor(corner + 0.5).astype(int)
    tl -= tl.min(axis=0)
    width = int(max(t[0] + r.shape[1] for t, (r, _) in zip(tl, rotated)))
    height = int(max(t[1] + r.shape[0] for t, (r, _) in zip(tl, rotated)))
    canvas = np.zeros((height, width, 3), np.uint8)
    best = np.full((height, width), np.inf, np.float32)
    blade = np.zeros((height, width), bool) if masks is not None else None
    centers: list[tuple[float, float]] = []
    for i, ((imr, valid), (x0, y0)) in enumerate(zip(rotated, tl)):
        nh, nw = imr.shape[:2]
        cx, cy = x0 + half[i][0], y0 + half[i][1]
        centers.append((float(cx), float(cy)))
        dist = np.abs(np.arange(y0, y0 + nh, dtype=np.float32) - np.float32(cy))[:, None]
        reg = best[y0:y0 + nh, x0:x0 + nw]
        sel = (valid > 0) & (dist < reg)
        canvas[y0:y0 + nh, x0:x0 + nw][sel] = imr[sel]
        reg[sel] = np.broadcast_to(dist, reg.shape)[sel]
        if blade is not None:
            m = masks[i]
            region = blade[y0:y0 + nh, x0:x0 + nw]
            region[sel] = _rotate_mask(m, angle_deg)[sel] if m is not None else False

    # 4. recorte a la banda de la pala
    if blade is not None:
        band = _band_columns(blade)
        if band is None:
            warnings.append("las máscaras no contienen pala: la cara no se recorta")
        else:
            canvas = np.ascontiguousarray(canvas[:, band[0]:band[1]])
            centers = [(x - band[0], y) for x, y in centers]

    return FaceStrip(image=canvas, centers=centers, angle_deg=float(angle_deg),
                     fine_applied=fine_applied, warnings=warnings)


def pad_rows(strip: FaceStrip, top: int, bottom: int) -> FaceStrip:
    """Añade filas negras arriba y abajo; desplaza `centers`."""
    image = cv2.copyMakeBorder(strip.image, int(top), int(bottom), 0, 0,
                               cv2.BORDER_CONSTANT, value=(0, 0, 0))
    return replace(strip, image=image, centers=[(x, y + top) for x, y in strip.centers],
                   fine_applied=list(strip.fine_applied), warnings=list(strip.warnings))
