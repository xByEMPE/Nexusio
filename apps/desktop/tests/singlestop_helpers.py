"""Escena sintética compartida por las pruebas Single Stop: una pala vertical y vistas a lo largo de ella."""
import math

import cv2
import numpy as np

from nexus_desktop.singlestop.stitch import FaceStrip

VIEW_H, VIEW_W = 300, 400
CX, CY0 = 449.5, 2599.5            # centro de la primera vista (raíz) en la escena
BLADE_X0, BLADE_X1 = 350, 550      # columnas de la pala en la escena (ancho 200)


def scene(h=3000, w=900):
    """Fondo con ruido de baja frecuencia y una pala clara vertical con marcas cada 50 px.

    Las marcas varían en largo, grosor y posición para que no sean periódicas.
    Devuelve (imagen BGR, máscara de pala).
    """
    rng = np.random.default_rng(7)
    low = rng.uniform(40, 140, (h // 100, w // 100, 3)).astype(np.float32)
    img = cv2.resize(low, (w, h), interpolation=cv2.INTER_CUBIC)
    img += rng.normal(0, 3, img.shape).astype(np.float32)
    img[:, BLADE_X0:BLADE_X1] = (215, 220, 225)
    for y in range(25, h, 50):
        x0 = BLADE_X0 + int(rng.integers(10, 90))
        x1 = min(BLADE_X1 - 5, x0 + int(rng.integers(30, 100)))
        t = int(rng.integers(2, 7))
        img[y:y + t, x0:x1] = (60, 70, 80)
    mask = np.zeros((h, w), np.uint8)
    mask[:, BLADE_X0:BLADE_X1] = 255
    return np.clip(img, 0, 255).astype(np.uint8), mask


SCENE, SCENE_MASK = scene()


def _view_matrix(angle, cx, cy):
    """Matriz foto -> escena: la dirección raíz→punta (arriba en la escena) queda a `angle` en la foto."""
    a = math.radians(angle)
    c, s = math.cos(a), math.sin(a)
    pcx, pcy = (VIEW_W - 1) / 2, (VIEW_H - 1) / 2
    return np.array([[c, s, cx - c * pcx - s * pcy],
                     [-s, c, cy + s * pcx - c * pcy]], np.float64)


def views(scene_img, angle, step, n, scene_mask=None, angles=None):
    """n fotos 400×300 a lo largo de la pala, de la raíz a la punta.

    Los desplazamientos son los teóricos, en coordenadas de la foto sin girar (x derecha,
    y abajo), como `geometry.image_offsets`. Con `scene_mask` devuelve también las máscaras.
    `angles` (uno por foto) gira cada foto por separado (el dron giraba al tomarla); los
    desplazamientos siguen en la cámara de la cara (`angle`).
    """
    a = math.radians(angle)
    angles = [angle] * n if angles is None else angles
    imgs, masks, off = [], [], []
    for i in range(n):
        m = _view_matrix(angles[i], CX, CY0 - step * i)
        flags = cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP
        imgs.append(cv2.warpAffine(scene_img, m, (VIEW_W, VIEW_H), flags=flags))
        if scene_mask is not None:
            masks.append(cv2.warpAffine(scene_mask, m, (VIEW_W, VIEW_H), flags=flags))
        off.append((step * i * math.sin(a), -step * i * math.cos(a)))
    off = np.array(off, dtype=float)
    if scene_mask is not None:
        return imgs, off, masks
    return imgs, off


def across(offsets, angle, shifts):
    """Desplaza cada foto `shifts[i]` px de lado (perpendicular a la pala), en la cámara de la cara."""
    a = math.radians(angle)
    side = np.array([math.cos(a), math.sin(a)])      # derecha de la tira girada, vista en la foto
    return offsets + np.outer(np.asarray(shifts, dtype=float), side)


def blade_centres(strip: FaceStrip, rows=None):
    """Centro de la pala clara (columna) en cada fila de la tira; NaN donde no hay pala."""
    img = strip.image
    light = (img.min(axis=2) >= 200)
    out = np.full(img.shape[0], np.nan)
    for r in (range(img.shape[0]) if rows is None else rows):
        xs = np.flatnonzero(light[r])
        if xs.size >= 100:                     # la pala mide 200 px: menos es una marca o nada
            out[r] = (xs[0] + xs[-1]) / 2.0    # entre sus bordes (las marcas nunca tocan el borde)
    return out


def expected_crop(step, n):
    """Lo que debe dar la unión de `views(SCENE, 0, step, n)`."""
    top = int(CY0 - step * (n - 1) - (VIEW_H - 1) / 2)
    left = int(CX - (VIEW_W - 1) / 2)
    return SCENE[top:top + step * (n - 1) + VIEW_H, left:left + VIEW_W]


def psnr(a, b):
    mse = np.mean((a.astype(np.float64) - b.astype(np.float64)) ** 2)
    return float("inf") if mse == 0 else 10 * math.log10(255 ** 2 / mse)


def _aligned_scene(strip: FaceStrip):
    """Escena alineada con la tira por el centro de la primera foto, que nunca se mueve.

    La tira es la escena trasladada (el giro de la unión deshace el de las vistas), a cualquier
    ángulo. Devuelve (escena BGR float, columna, fila de la escena para la fila 0 de la tira).
    """
    c0x, c0y = strip.centers[0]
    return SCENE.astype(np.float32), int(round(CX - c0x)), int(round(CY0 - c0y))


def scene_psnr(strip: FaceStrip) -> float:
    """PSNR de la tira frente a la escena, solo en los píxeles que la tira cubre."""
    scene_f, dx, dy = _aligned_scene(strip)
    h, w = strip.image.shape[:2]
    ref = scene_f[dy:dy + h, dx:dx + w]
    covered = strip.image.max(axis=2) > 0
    mse = np.mean((strip.image.astype(np.float32)[covered] - ref[covered]) ** 2)
    return float("inf") if mse == 0 else 10 * math.log10(255 ** 2 / mse)


def seam_error(strip: FaceStrip, band=30, search=20):
    """Mayor desplazamiento vertical (px) de una franja de la tira respecto a la escena.

    Vale a cualquier ángulo. Cada franja de `band` filas se compara, solo en los píxeles que
    la tira cubre, con la escena desplazada ±`search` filas.
    """
    img = strip.image.astype(np.float32)
    scene_f, dx, dy0 = _aligned_scene(strip)
    h, w = img.shape[:2]
    worst = 0
    for r in range(0, h - band, band):
        part = img[r:r + band]
        covered = part.max(axis=2) > 0
        if covered.mean() < 0.6:           # los extremos (solo una esquina de foto) no dicen nada
            continue
        errs = []
        for d in range(-search, search + 1):
            y = r + dy0 + d
            ref = scene_f[y:y + band, dx:dx + w]
            errs.append(np.abs(part - ref)[covered].mean())
        worst = max(worst, abs(int(np.argmin(errs)) - search))
    return worst
