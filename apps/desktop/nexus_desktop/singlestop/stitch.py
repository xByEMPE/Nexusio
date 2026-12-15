"""Unión de una cara Single Stop como en Standard: giro por foto, posición por el vuelo, alineación con
la pala, fusión con rampas y relleno (puro, sin E/S)."""
from __future__ import annotations

from dataclasses import dataclass, field, replace

import cv2
import numpy as np

from nexus_desktop.singlestop.geometry import rotate_offsets

# alineación con la pala (máscara del modelo), en píxeles de la foto reducida
MASK_MAX_DX_PX = 60             # desplazamiento lateral por unión respecto a la geometría, como mucho
EDGE_AGREE_PX = 8               # los dos bordes de la pala deben pedir el mismo desplazamiento
MIN_OVERLAP_ROWS = 10           # filas comunes mínimas para alinear (como Standard)
MIN_RUN_PX = 8                  # tramo mínimo de pala en una fila
TRACK_JUMP_PX = 20              # salto máximo del centro de la pala entre filas seguidas
# paso entre fotos a lo largo de la pala, como fracción del largo de la foto (límites de Standard)
STEP_MIN_RATIO, STEP_MAX_RATIO, STEP_FALLBACK_RATIO = 0.10, 0.95, 0.70
EXPOSURE_MAX_L = 40.0           # corrección máxima de luminosidad de una foto (niveles de L, 0–255)
EXPOSURE_MIN_PIXELS = 500       # píxeles comunes mínimos para comparar la luminosidad de dos fotos
RAMP_FLOOR = 1e-3               # peso mínimo de una foto en su zona: donde está sola, cuenta entera

# ajuste fino por gradiente (`refine_shift`): se conserva, pero `stitch_face` ya no lo usa
FINE_MAX_SHIFT_PX = 40          # tope del ajuste fino, en píxeles de la foto reducida
FINE_MIN_SCORE = 0.5

FINE_SEARCH_PX = 3 * FINE_MAX_SHIFT_PX   # se busca más allá del tope para saber si el mejor encaje está fuera
FINE_MIN_MARGIN = 0.05          # ventaja mínima del mejor encaje sobre el siguiente (si no, ambiguo)
FINE_SMALL_PX = 3               # correcciones hasta aquí no se verifican más (inofensivas aunque fallen)
FINE_AGREEMENT_RATIO = 0.5      # tras corregir, la diferencia de píxeles debe bajar al menos a la mitad
PEAK_RADIUS_PX = 12             # entorno del mejor encaje que no cuenta como «siguiente»
MIN_COMMON_FRACTION = 0.1       # zona común válida mínima, como fracción de la foto: si no, no hay qué comparar
MIN_OVERLAP_PX = 16             # zona común mínima (alto y ancho) para intentar el ajuste fino
VALID_LEVEL = 250               # nivel de la máscara girada a partir del cual el píxel no se mezcla con el borde
_FLAT_STD = 1e-3                # gradiente casi nulo: zona lisa, sin nada que comparar


@dataclass
class FaceStrip:
    image: np.ndarray                    # BGR, punta arriba
    centers: list[tuple[float, float]]   # (x, y) del centro de cada foto en `image`, en el orden de entrada
    angle_deg: float                     # giro de la cara (el de los desplazamientos)
    fine_applied: list[bool]             # por unión entre fotos vecinas (n-1)
    warnings: list[str]
    angles: list[float] = field(default_factory=list)   # giro aplicado a cada foto, en el orden de entrada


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


def mask_in_photo(mask_rotated: np.ndarray, angle_deg: float, shape: tuple[int, ...]) -> np.ndarray:
    """Máscara calculada sobre la foto girada `angle_deg` (`rotate_image`) llevada a la foto sin girar."""
    m, _nw, _nh = _rotation(shape, angle_deg)
    inv = cv2.invertAffineTransform(m)
    src = np.where(mask_rotated > 0, 255, 0).astype(np.uint8)
    return cv2.warpAffine(src, inv, (shape[1], shape[0]), flags=cv2.INTER_NEAREST,
                          borderMode=cv2.BORDER_CONSTANT, borderValue=0)


@dataclass
class _Edges:
    """Bordes de la pala por fila en una foto girada (pala casi vertical), siguiendo un solo tramo."""
    rows: np.ndarray       # filas con pala
    left: np.ndarray       # primera columna de la pala en cada fila
    right: np.ndarray      # última columna
    left_ok: np.ndarray    # el borde es de la pala, no el límite de la foto
    right_ok: np.ndarray

    def at(self) -> dict[int, int]:
        return {int(r): i for i, r in enumerate(self.rows)}


def _runs(row: np.ndarray) -> list[tuple[int, int]]:
    """Tramos [x0, x1] de píxeles de pala en una fila (al menos MIN_RUN_PX)."""
    xs = np.flatnonzero(row)
    if xs.size == 0:
        return []
    cuts = np.flatnonzero(np.diff(xs) > 1)
    starts = np.concatenate([[0], cuts + 1])
    ends = np.concatenate([cuts, [xs.size - 1]])
    return [(int(xs[a]), int(xs[b])) for a, b in zip(starts, ends) if xs[b] - xs[a] + 1 >= MIN_RUN_PX]


def _blade_edges(blade: np.ndarray, valid: np.ndarray) -> _Edges | None:
    """Sigue la pala fila a fila en la foto girada.

    Empieza en la fila central con el tramo más cercano al centro de la foto (el dron apunta a la
    pala) y sube y baja eligiendo en cada fila el tramo más cercano al anterior; se detiene si el
    tramo salta más de TRACK_JUMP_PX. Así una mancha suelta de la máscara (cielo, torre) no cuenta.
    """
    h, w = blade.shape
    inside = valid > 0
    m = blade & inside
    found: dict[int, tuple[int, int]] = {}
    start = next((r for d in range(h // 2 + 1) for r in (h // 2 - d, h // 2 + d)
                  if 0 <= r < h and _runs(m[r])), None)
    if start is None:
        return None
    first = min(_runs(m[start]), key=lambda t: abs((t[0] + t[1]) / 2 - (w - 1) / 2))
    found[start] = first
    for step in (-1, 1):
        prev = first
        r = start + step
        while 0 <= r < h:
            runs = _runs(m[r])
            if not runs:
                break
            c = (prev[0] + prev[1]) / 2
            run = min(runs, key=lambda t: abs((t[0] + t[1]) / 2 - c))
            if abs((run[0] + run[1]) / 2 - c) > TRACK_JUMP_PX:
                break
            found[r] = prev = run
            r += step
    rows = np.array(sorted(found))
    left = np.array([found[r][0] for r in rows])
    right = np.array([found[r][1] for r in rows])
    left_ok = np.array([x > 0 and inside[r, x - 1] for r, x in zip(rows, left)], dtype=bool)
    right_ok = np.array([x < w - 1 and inside[r, x + 1] for r, x in zip(rows, right)], dtype=bool)
    return _Edges(rows, left, right, left_ok, right_ok)


def _seam_dx(prev: _Edges, cur: _Edges, prev_tl: tuple[int, int], cur_tl: tuple[int, int]) -> float | None:
    """Desplazamiento lateral de `cur` para que la pala siga sin escalón en la zona común.

    Como en Standard (centro de la pala en las filas comunes), pero con los dos bordes por
    separado: deben pedir lo mismo (EDGE_AGREE_PX), así una mancha pegada a un borde en una sola
    de las fotos no mueve nada. Si un borde queda fuera de las fotos (la pala, ancha cerca de la
    raíz, llena la foto) vale el otro. None si no hay bastantes filas comunes.
    """
    pa, ca = prev.at(), cur.at()
    dl, dr = [], []
    for r_canvas in range(max(prev_tl[1] + int(prev.rows[0]), cur_tl[1] + int(cur.rows[0])),
                          min(prev_tl[1] + int(prev.rows[-1]), cur_tl[1] + int(cur.rows[-1])) + 1):
        i, j = pa.get(r_canvas - prev_tl[1]), ca.get(r_canvas - cur_tl[1])
        if i is None or j is None:
            continue
        if prev.left_ok[i] and cur.left_ok[j]:
            dl.append((prev_tl[0] + prev.left[i]) - (cur_tl[0] + cur.left[j]))
        if prev.right_ok[i] and cur.right_ok[j]:
            dr.append((prev_tl[0] + prev.right[i]) - (cur_tl[0] + cur.right[j]))
    if len(dl) < MIN_OVERLAP_ROWS and len(dr) < MIN_OVERLAP_ROWS:
        return None
    if len(dl) < MIN_OVERLAP_ROWS or len(dr) < MIN_OVERLAP_ROWS:   # un borde fuera de la foto: vale el otro
        return float(np.median(dl if len(dl) >= MIN_OVERLAP_ROWS else dr))
    ml, mr = float(np.median(dl)), float(np.median(dr))
    if abs(ml - mr) > EDGE_AGREE_PX:
        return None
    return (ml + mr) / 2.0


def _frame_length(valid: np.ndarray) -> int:
    """Alto de la foto girada en su columna central (lo que mide la foto a lo largo de la pala)."""
    return int((valid[:, valid.shape[1] // 2] > 0).sum())


def _exposure_offsets(images: list[np.ndarray], valid: list[np.ndarray], blades: list[np.ndarray | None],
                      tl: np.ndarray) -> np.ndarray:
    """Corrección de luminosidad (canal L de LAB, en niveles) de cada foto, medida en lo que dos fotos
    vecinas ven a la vez.

    La cámara ajusta la exposición según lo que llena la foto (pala, cielo o bosque), así que la
    misma zona de la pala sale más clara o más oscura en fotos vecinas. En cada unión se compara la
    mediana de L de las dos fotos en su zona común (solo en la pala si hay máscaras de las dos); las
    diferencias se acumulan y se centran, sin pasar de EXPOSURE_MAX_L. Es la idea de Standard
    (igualar el canal L) medida donde las fotos coinciden, no en la foto entera.
    """
    n = len(images)
    lum = [cv2.cvtColor(img, cv2.COLOR_BGR2LAB)[:, :, 0] for img in images]
    steps = np.zeros(n)
    for k in range(n - 1):
        (x0, y0), (x1, y1) = tl[k], tl[k + 1]
        h0, w0 = lum[k].shape
        h1, w1 = lum[k + 1].shape
        ax, ay = max(x0, x1), max(y0, y1)
        bx, by = min(x0 + w0, x1 + w1), min(y0 + h0, y1 + h1)
        if bx - ax < MIN_OVERLAP_ROWS or by - ay < MIN_OVERLAP_ROWS:
            continue
        sa = (slice(ay - y0, by - y0), slice(ax - x0, bx - x0))
        sb = (slice(ay - y1, by - y1), slice(ax - x1, bx - x1))
        common = (valid[k][sa] > 0) & (valid[k + 1][sb] > 0)
        if blades[k] is not None and blades[k + 1] is not None:
            common &= blades[k][sa] & blades[k + 1][sb]
        if int(common.sum()) < EXPOSURE_MIN_PIXELS:
            continue
        steps[k + 1] = float(np.median(lum[k][sa][common])) - float(np.median(lum[k + 1][sb][common]))
    offsets = np.cumsum(steps)
    return np.clip(offsets - np.median(offsets), -EXPOSURE_MAX_L, EXPOSURE_MAX_L)


def _shift_lightness(img: np.ndarray, offset: float) -> np.ndarray:
    if abs(offset) < 0.5:
        return img
    l, a, b = cv2.split(cv2.cvtColor(img, cv2.COLOR_BGR2LAB))
    l = np.clip(l.astype(np.float32) + offset, 0, 255).astype(np.uint8)
    return cv2.cvtColor(cv2.merge((l, a, b)), cv2.COLOR_LAB2BGR)


def stitch_face(images: list[np.ndarray], offsets: np.ndarray, angle_deg: float,
                masks: list[np.ndarray | None] | None = None, fine: bool = True,
                photo_angles: list[float] | None = None) -> FaceStrip:
    """Une las fotos de una cara en una tira vertical con la punta arriba, como Standard.

    - Cada foto se gira para dejar la pala vertical (`photo_angles`, por defecto `angle_deg` para
      todas) y se conserva entera: el lienzo se amplía y las esquinas vacías quedan vacías.
    - Posición a lo largo de la tira: la de los datos del vuelo (`offsets`, de
      `geometry.photo_layout` o `image_offsets`, girados `angle_deg`). Un paso fuera del 10–95 %
      del largo de la foto se cambia por el 70 %, como en Standard.
    - Con `masks` (pala de cada foto sin girar, o None) y `fine`: cada foto se desplaza de lado para
      que los bordes de la pala sigan sin escalón en la zona común con la anterior (hasta
      MASK_MAX_DX_PX); la unión que no cumple se queda en la geometría y cuenta en `fine_applied`.
      Sin máscaras o con `fine=False`, solo geometría. El giro no se corrige con la máscara: los
      bordes de la pala no son paralelos (la cuerda crece y decrece), y su inclinación media mide
      ese estrechamiento, no un error de giro.
    - Luminosidad igualada con la zona común de cada par de fotos (en la pala si hay máscaras) y
      fusión con rampas lineales en los solapes; solo se recorta el borde vacío del lienzo.
    El ajuste por gradiente (`refine_shift`) ya no se usa aquí: con fotos reales casi nunca
    encontraba un encaje fiable (1 de 276 uniones en el ejemplo T01).
    """
    n = len(images)
    offsets = np.asarray(offsets, dtype=float).reshape(-1, 2)
    if n == 0:
        raise ValueError("no hay fotos que unir")
    if len(offsets) != n:
        raise ValueError(f"{n} fotos y {len(offsets)} desplazamientos")
    if masks is not None and len(masks) != n:
        raise ValueError(f"{n} fotos y {len(masks)} máscaras")
    angles = [float(angle_deg)] * n if photo_angles is None else [float(a) for a in photo_angles]
    if len(angles) != n:
        raise ValueError(f"{n} fotos y {len(angles)} giros")
    for i, (img, m) in enumerate(zip(images, masks or [None] * n)):
        if m is not None and m.shape[:2] != img.shape[:2]:
            raise ValueError(f"la máscara de la foto {i + 1} mide {m.shape[1]}×{m.shape[0]} "
                             f"y la foto {img.shape[1]}×{img.shape[0]}")
    align = fine and masks is not None
    warnings: list[str] = []

    # 1. giro de cada foto (el de los datos del vuelo)
    rotated = [rotate_image(img, a) for img, a in zip(images, angles)]
    blades = [(_rotate_mask(m, a) if m is not None else None) for m, a in zip(masks or [None] * n, angles)]
    edges = [(_blade_edges(b, v) if b is not None and align else None) for b, (_, v) in zip(blades, rotated)]
    half = np.array([((r.shape[1] - 1) / 2.0, (r.shape[0] - 1) / 2.0) for r, _ in rotated])

    # 2. posición: a lo largo, la geometría (con los límites de Standard); de lado, la pala
    ro = rotate_offsets(offsets, angle_deg)
    geo = ro - half                                   # esquina superior izquierda según la geometría
    corner = geo.copy()
    fine_applied: list[bool] = []
    fallback = 0
    for k in range(n - 1):
        step = ro[k + 1, 1] - ro[k, 1]
        length = _frame_length(rotated[k][1])
        if not STEP_MIN_RATIO * length <= abs(step) <= STEP_MAX_RATIO * length:
            step = (1.0 if step >= 0 else -1.0) * STEP_FALLBACK_RATIO * length
            fallback += 1
        corner[k + 1, 1] = corner[k, 1] + step + half[k, 1] - half[k + 1, 1]
        corner[k + 1, 0] = corner[k, 0] + geo[k + 1, 0] - geo[k, 0]
        dx = None
        if align and edges[k] is not None and edges[k + 1] is not None:
            tl_prev = (int(np.floor(corner[k, 0] + 0.5)), int(np.floor(corner[k, 1] + 0.5)))
            tl_cur = (int(np.floor(corner[k + 1, 0] + 0.5)), int(np.floor(corner[k + 1, 1] + 0.5)))
            dx = _seam_dx(edges[k], edges[k + 1], tl_prev, tl_cur)
            if dx is not None and abs(dx) > MASK_MAX_DX_PX:
                dx = None
        if dx is not None:
            corner[k + 1, 0] += dx
        fine_applied.append(dx is not None)
    failed = fine_applied.count(False)
    if align and failed * 2 > n - 1:
        warnings.append(f"ajuste fino no aplicado en {failed} de {n - 1} uniones")
    if fallback:
        warnings.append(f"paso entre fotos fuera de rango en {fallback} de {n - 1} uniones: se usó el "
                        f"{STEP_FALLBACK_RATIO:.0%} de la foto".replace("%", " %"))

    tl = np.floor(corner + 0.5).astype(int)
    tl -= tl.min(axis=0)

    # 3. luminosidad igualada en lo que ven a la vez dos fotos vecinas
    runs = [(_run_pixels(e, b.shape) if e is not None else None) for e, b in zip(edges, blades)]
    exposure = _exposure_offsets([r for r, _ in rotated], [v for _, v in rotated], runs, tl)
    images_eq = [_shift_lightness(r, o) for (r, _), o in zip(rotated, exposure)]

    # 4. fusión con rampas lineales en los solapes
    width = int(max(t[0] + r.shape[1] for t, (r, _) in zip(tl, rotated)))
    height = int(max(t[1] + r.shape[0] for t, (r, _) in zip(tl, rotated)))
    acc = np.zeros((height, width, 3), np.float32)
    weight = np.zeros((height, width), np.float32)
    spans = [(int(t[1]), int(t[1]) + r.shape[0]) for t, (r, _) in zip(tl, rotated)]
    for i, (img, (_, valid)) in enumerate(zip(images_eq, rotated)):
        h, w = img.shape[:2]
        x0, y0 = int(tl[i][0]), int(tl[i][1])
        ramp = np.ones(h, np.float32)
        for j in (i - 1, i + 1):
            if not 0 <= j < n:
                continue
            a, b = max(spans[i][0], spans[j][0]), min(spans[i][1], spans[j][1])
            if b - a <= 1:
                continue
            t = np.linspace(0.0, 1.0, b - a, dtype=np.float32)
            up = (tl[i][1] + half[i][1]) < (tl[j][1] + half[j][1])      # i está por encima de j
            ramp[a - y0:b - y0] *= (1.0 - t) if up else t
        wmap = np.maximum(ramp, RAMP_FLOOR)[:, None] * (valid > 0)
        acc[y0:y0 + h, x0:x0 + w] += img.astype(np.float32) * wmap[:, :, None]
        weight[y0:y0 + h, x0:x0 + w] += wmap
    covered = weight > 0
    np.divide(acc, weight[:, :, None], out=acc, where=covered[:, :, None])
    canvas = np.clip(acc + 0.5, 0, 255).astype(np.uint8)
    del acc

    # 5. solo se recorta el borde vacío
    ys, xs = np.nonzero(covered)
    top, left = int(ys.min()), int(xs.min())
    canvas = np.ascontiguousarray(canvas[top:int(ys.max()) + 1, left:int(xs.max()) + 1])
    centers = [(float(t[0] + hx - left), float(t[1] + hy - top)) for t, (hx, hy) in zip(tl, half)]
    return FaceStrip(image=canvas, centers=centers, angle_deg=float(angle_deg),
                     fine_applied=fine_applied, warnings=warnings, angles=angles)


def _run_pixels(edges: _Edges, shape: tuple[int, int]) -> np.ndarray:
    """Píxeles de la pala seguida (entre sus bordes, fila a fila)."""
    out = np.zeros(shape, bool)
    for r, x0, x1 in zip(edges.rows, edges.left, edges.right):
        out[r, x0:x1 + 1] = True
    return out


def pad_rows(strip: FaceStrip, top: int, bottom: int) -> FaceStrip:
    """Añade filas negras arriba y abajo; desplaza `centers`."""
    image = cv2.copyMakeBorder(strip.image, int(top), int(bottom), 0, 0,
                               cv2.BORDER_CONSTANT, value=(0, 0, 0))
    return replace(strip, image=image, centers=[(x, y + top) for x, y in strip.centers],
                   fine_applied=list(strip.fine_applied), warnings=list(strip.warnings),
                   angles=list(strip.angles))
