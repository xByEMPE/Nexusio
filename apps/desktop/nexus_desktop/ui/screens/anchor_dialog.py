"""«Ajustar raíz y punta…» (Single Stop): el técnico coloca y confirma la raíz y la punta sobre la tira.

Se ven los dos extremos de la tira a resolución completa: por cada línea, una zona de ZONE_PHOTOS
alturas de foto alrededor de ella (alargada hasta la imagen si la línea cae en el relleno negro), con
barras de desplazamiento. Un clic en la imagen de la punta
coloca la línea de la punta en esa fila (lo mismo con la raíz); el clic se limita a la zona, que
siempre está dentro de la tira, así que nunca sale una fila fuera de ella.

Las líneas parten de las anclas de la sección (`anchors`; sin ellas, de la calibración). Si la punta
no está confirmada y hay modelo, parte de la propuesta del modelo (`propose_tip_row`). Una línea
deducida que cae fuera de la tira (con una sola referencia confirmada) no se muestra.

Confirmar es un acto del técnico sobre una línea que ve: solo cuenta una línea colocada con un clic en
esta ventana o confirmada en una sesión anterior (`anchors`). Las estimadas con el vuelo, deducidas de
la otra o propuestas por el modelo se dibujan discontinuas; «Usar esta línea» la da por colocada, y
solo se puede si está dentro de la imagen (no en el relleno negro) y a la vista al abrir. Colocar una
línea nunca hace confirmable la otra (una deducida sigue deducida).

Resultado (`result`, también pasado a `on_close`): `(fila_raíz | None, fila_punta | None)` en píxeles
de la tira guardada, o None si se cancela. La ventana no comprueba que las filas cuadren con la
longitud: eso lo hace `reanchor` al aceptar. Las imágenes Tk se sueltan al cerrar (`destroy`), en el
hilo de Tk.
"""
from __future__ import annotations

import logging
import math
import tkinter as tk
from pathlib import Path
from tkinter import ttk
from typing import Callable

import numpy as np
from PIL import Image, ImageTk

from nexus_desktop.domain.marking import canvas_to_image
from nexus_desktop.domain.reconstruction import SectionResult, load_image
from nexus_desktop.singlestop.tip_proposal import content_rows, propose_tip_row
from nexus_desktop.ui.theme import TOKENS, font
from nexus_desktop.vision.stitcher import MAX_HEIGHT, MAX_WIDTH

log = logging.getLogger(__name__)

TITLE = "Raíz y punta de la pala"
INTRO = ("Pala {blade}, cara {face} (longitud {length} m). Haz clic en cada imagen para colocar la "
         "línea: la punta donde termina la pala y la raíz donde empieza. Una línea discontinua es solo "
         "una propuesta: colócala con un clic o, si es buena, pulsa «Usar esta línea». Con las dos "
         "confirmadas el radio queda confirmado; con una, anclado en esa.")
CONFIRM_BOTH = "Confirmar raíz y punta"
CONFIRM_ROOT = "Confirmar solo la raíz"
CONFIRM_TIP = "Confirmar solo la punta"
CANCEL = "Cancelar"
USE_LINE = "Usar esta línea"
CONFIRMABLE = ("placed", "confirmed")   # orígenes que el técnico ha visto y aceptado
DASH = (6, 4)                           # línea sin aceptar: estimada, deducida o del modelo
LINE_NAMES = {"tip": "Punta", "root": "Raíz"}
NOT_PLACED = "Sin colocar: haz clic en la imagen."
ORIGINS = {"confirmed": "confirmada", "estimated": "estimada con el vuelo", "derived": "deducida de la otra línea",
           "model": "propuesta por el modelo", "placed": "colocada"}
STRIP_UNREADABLE = "No se pudo abrir la tira {name}."
TIP_COLOR = TOKENS["caution"]
ROOT_COLOR = TOKENS["telemetry"]
LINE_COLORS = {"tip": TIP_COLOR, "root": ROOT_COLOR}
SHADOW = "#000000"
ZONE_PHOTOS = 1.5     # alto de cada zona, en alturas de foto
MIN_ZONE_PX = 200
CANVAS_W, CANVAS_H = 460, 420


def length_text(value: float) -> str:
    """82 -> «82»; 82,5 -> «82,5» (coma decimal)."""
    return f"{value:g}".replace(".", ",")


def photo_height_px(section: SectionResult) -> float:
    """Alto de una foto en la tira guardada: la foto se reduce como en la reconstrucción
    (`resize_for_processing`) y la tira por `scale_to_strip`. Sin ninguna foto legible, el alto
    máximo de esa reducción."""
    factor = float((section.chord or {}).get("scale_to_strip") or 1.0)
    for photo in section.photos:
        try:
            with Image.open(photo.path) as img:
                w, h = img.size
        except (OSError, ValueError, Image.DecompressionBombError):
            continue
        if w > 0 and h > 0:
            return h * min(1.0, MAX_WIDTH / w, MAX_HEIGHT / h) * factor
    return MAX_HEIGHT * factor


def _start_rows(section: SectionResult) -> tuple[float | None, float | None, bool, bool]:
    """(raíz, punta, raíz confirmada, punta confirmada) de las anclas o, sin ellas, de la calibración."""
    anchors = section.anchors or {}
    cal = section.calibration or {}
    if anchors:
        root, tip = anchors.get("root_row_px"), anchors.get("tip_row_px")
        return root, tip, bool(anchors.get("root_confirmed")), bool(anchors.get("tip_confirmed"))
    return cal.get("root_row_px"), cal.get("tip_row_px"), False, False


class AnchorDialog(tk.Toplevel):
    def __init__(self, parent, strip_path: Path, section: SectionResult, blade_length_m: float,
                 segmenter=None, on_close: Callable[[tuple | None], None] | None = None) -> None:
        super().__init__(parent)
        self.section = section
        self.on_close = on_close
        self.result: tuple[float | None, float | None] | None = None
        self.height_px = max(1, int(section.height_px))
        self.canvases: dict[str, tk.Canvas] = {}
        self.row_labels: dict[str, ttk.Label] = {}
        self.zones: dict[str, tuple[int, int]] = {}
        self._images: dict[str, ImageTk.PhotoImage] = {}
        self._widths: dict[str, int] = {}
        self._view_top: dict[str, float] = {}   # primera fila de la zona a la vista al abrir
        self.use_buttons: dict[str, ttk.Button] = {}
        self.origins: dict[str, str] = {}
        self.content: tuple[int, int] | None = None

        root, tip, root_ok, tip_ok = _start_rows(section)
        if root is not None and tip is not None:
            self.tip_at_top = tip < root
        else:
            self.tip_at_top = not (section.calibration or {}).get("root_at_top", False)
        strip = load_image(Path(strip_path))
        self.readable = strip is not None and strip.size > 0
        self.root_row = self._inside(root)
        self.tip_row = self._inside(tip)
        self.origins["root"] = "confirmed" if root_ok else ("derived" if tip_ok else "estimated")
        self.origins["tip"] = "confirmed" if tip_ok else ("derived" if root_ok else "estimated")
        if self.readable and not tip_ok and segmenter is not None:
            proposed = propose_tip_row(strip[:, :, :3], segmenter, self.tip_at_top)
            if proposed is not None:
                self.tip_row = self._inside(proposed)
                self.origins["tip"] = "model"

        self.title(TITLE)
        self.configure(background=TOKENS["background"])
        self.resizable(False, False)
        self.protocol("WM_DELETE_WINDOW", self._cancel)

        body = ttk.Frame(self, padding=24)
        body.pack(fill="both", expand=True)
        ttk.Label(body, text=TITLE, style="Title.TLabel").pack(anchor="w")
        ttk.Label(body, text=INTRO.format(blade=section.blade, face=section.face,
                                          length=length_text(blade_length_m)),
                  style="Muted.TLabel", wraplength=2 * CANVAS_W, justify="left").pack(anchor="w", pady=(4, 0))

        footer = ttk.Frame(body)
        footer.pack(side="bottom", fill="x", pady=(16, 0))
        self.cancel_button = ttk.Button(footer, text=CANCEL, command=self._cancel)
        self.cancel_button.pack(side="left")
        self.confirm_both_button = ttk.Button(footer, text=CONFIRM_BOTH, style="Accent.TButton",
                                              command=lambda: self._confirm("both"))
        self.confirm_both_button.pack(side="right")
        self.confirm_tip_button = ttk.Button(footer, text=CONFIRM_TIP, command=lambda: self._confirm("tip"))
        self.confirm_tip_button.pack(side="right", padx=(0, 8))
        self.confirm_root_button = ttk.Button(footer, text=CONFIRM_ROOT,
                                              command=lambda: self._confirm("root"))
        self.confirm_root_button.pack(side="right", padx=(0, 8))
        self.status_label = ttk.Label(body, text="", foreground=TOKENS["critical"], wraplength=2 * CANVAS_W,
                                      justify="left")
        self.status_label.pack(side="bottom", anchor="w", pady=(8, 0))

        panels = ttk.Frame(body)
        panels.pack(fill="both", expand=True, pady=(16, 0))
        if self.readable:
            half = max(MIN_ZONE_PX, ZONE_PHOTOS * photo_height_px(section)) / 2
            content = self.content = content_rows(strip)
            for col, line in enumerate(("tip", "root")):
                self.zones[line] = self._zone(line, half, content)
                self._build_panel(panels, col, line, strip, content)
        else:
            self.status_label.configure(text=STRIP_UNREADABLE.format(name=Path(strip_path).name))
        self._update()

        self.transient(parent.winfo_toplevel())
        # Si aún no se ve, la captura se hace al aparecer la ventana.
        self.bind("<Map>", lambda e: str(e.widget) == str(self) and self._grab(), add="+")
        self._grab()
        self.cancel_button.focus_set()

    # --- construcción ---

    def _inside(self, row: float | None) -> float | None:
        """La fila si está dentro de la tira (una línea deducida fuera de ella no se muestra)."""
        if row is None or not math.isfinite(row) or not 0 <= row <= self.height_px - 1:
            return None
        return float(row)

    def _end_row(self, line: str) -> int:
        """Fila del extremo de la tira donde debería estar `line` si no hay línea."""
        at_top = self.tip_at_top if line == "tip" else not self.tip_at_top
        return 0 if at_top else self.height_px - 1

    def _zone(self, line: str, half: float, content: tuple[int, int] | None) -> tuple[int, int]:
        """[arriba, abajo) de la zona de `line`, dentro de la tira, centrada en la línea si la hay.

        Si la línea cae en las filas negras de relleno (fuera de las fotos), la zona se alarga hasta
        `half` filas dentro de la imagen: la pala que hay que ver está ahí, no en el relleno."""
        row = getattr(self, f"{line}_row")
        center = row if row is not None else self._end_row(line)
        size = min(self.height_px, int(round(2 * half)))
        top = min(max(int(round(center - half)), 0), self.height_px - size)
        bottom = top + size
        if content is not None:
            first, last = content
            if center < first:
                bottom = max(bottom, min(self.height_px, int(round(first + half))))
            elif center > last:
                top = min(top, max(0, int(round(last - half))))
        return top, bottom

    def _build_panel(self, parent: ttk.Frame, col: int, line: str, strip: np.ndarray,
                     content: tuple[int, int] | None) -> None:
        frame = ttk.Frame(parent, style="Panel.TFrame", padding=8)
        frame.grid(row=0, column=col, sticky="nsew", padx=(0 if col == 0 else 8, 0))
        head = ttk.Frame(frame, style="Panel.TFrame")
        head.pack(fill="x")
        ttk.Label(head, text=LINE_NAMES[line], style="Panel.TLabel", foreground=LINE_COLORS[line],
                  font=font(11, "bold")).pack(side="left")
        self.row_labels[line] = ttk.Label(head, text="", style="Panel.Muted.TLabel")
        self.row_labels[line].pack(side="left", padx=(8, 0))
        self.use_buttons[line] = ttk.Button(head, text=USE_LINE, command=lambda l=line: self.use_line(l))
        self.use_buttons[line].pack(side="right")

        top, bottom = self.zones[line]
        crop = strip[top:bottom, :, :3]
        image = Image.fromarray(np.ascontiguousarray(crop[:, :, ::-1]))
        photo = ImageTk.PhotoImage(image, master=self)
        self._images[line], self._widths[line] = photo, image.width

        area = ttk.Frame(frame, style="Panel.TFrame")
        area.pack(fill="both", expand=True, pady=(6, 0))
        canvas = tk.Canvas(area, width=CANVAS_W, height=CANVAS_H, background=TOKENS["surface"],
                           highlightthickness=0, borderwidth=0, cursor="crosshair",
                           scrollregion=(0, 0, image.width, image.height))
        yscroll = ttk.Scrollbar(area, orient="vertical", command=canvas.yview)
        xscroll = ttk.Scrollbar(area, orient="horizontal", command=canvas.xview)
        canvas.configure(yscrollcommand=yscroll.set, xscrollcommand=xscroll.set)
        canvas.grid(row=0, column=0, sticky="nsew")
        yscroll.grid(row=0, column=1, sticky="ns")
        xscroll.grid(row=1, column=0, sticky="ew")
        canvas.create_image(0, 0, image=photo, anchor="nw", tags="strip")
        canvas.bind("<Button-1>", lambda e, l=line: self._click(l, e))
        canvas.bind("<MouseWheel>", lambda e, c=canvas: c.yview_scroll(-1 if e.delta > 0 else 1, "units"))
        canvas.bind("<Shift-MouseWheel>", lambda e, c=canvas: c.xview_scroll(-1 if e.delta > 0 else 1, "units"))
        self.canvases[line] = canvas
        # la línea (o el extremo de la tira) a la vista; si cae en el relleno negro, el borde de la
        # imagen, que es donde está la pala; y la pala centrada a lo ancho
        row = getattr(self, f"{line}_row")
        focus = row if row is not None else self._end_row(line)
        if content is not None:
            focus = min(max(focus, content[0]), content[1])
        center = focus - top
        view_top = 0.0
        if image.height > CANVAS_H:
            view_top = min(max(0.0, center - CANVAS_H / 2), image.height - CANVAS_H)
            canvas.yview_moveto(view_top / image.height)
        self._view_top[line] = view_top
        if image.width > CANVAS_W:
            canvas.xview_moveto(max(0.0, (image.width - CANVAS_W) / 2 / image.width))

    def _grab(self) -> None:
        """Modal: mientras está abierto, la pantalla de debajo no recibe clics."""
        try:
            self.grab_set()
        except tk.TclError:  # la ventana aún no se ve (o la raíz está oculta, en las pruebas)
            pass

    # --- líneas ---

    def _click(self, line: str, event) -> None:
        """Clic en la imagen de `line`: la línea va a esa fila, limitada a la zona (dentro de la tira)."""
        if line not in self.zones:
            return
        canvas = self.canvases[line]
        top, bottom = self.zones[line]
        mark = canvas_to_image(canvas.canvasx(event.x), canvas.canvasy(event.y), 1.0, 0, -top)
        self.set_row(line, min(max(mark.y, top), bottom - 1), origin="placed")

    def confirmable(self, line: str) -> bool:
        """La línea existe y el técnico la ha colocado aquí o la confirmó en una sesión anterior."""
        return self.readable and getattr(self, f"{line}_row") is not None and self.origins[line] in CONFIRMABLE

    def can_use(self, line: str) -> bool:
        """«Usar esta línea»: línea aún sin aceptar, dentro de la imagen (no en el relleno negro) y a la
        vista en su panel al abrir la ventana."""
        row = getattr(self, f"{line}_row")
        if not self.readable or row is None or self.origins[line] in CONFIRMABLE or self.content is None:
            return False
        if line not in self.zones or not self.content[0] <= row <= self.content[1]:
            return False
        y = row - self.zones[line][0]
        return self._view_top[line] <= y <= self._view_top[line] + CANVAS_H

    def use_line(self, line: str) -> None:
        """Da por colocada la línea que se ve (estimada, deducida o propuesta por el modelo)."""
        if self.can_use(line):
            self.set_row(line, getattr(self, f"{line}_row"), origin="placed")

    def set_row(self, line: str, row: float, origin: str = "placed") -> None:
        """Coloca la línea `line` («root» o «tip») en la fila `row`, limitada a la tira."""
        row = min(max(float(row), 0.0), float(self.height_px - 1))
        setattr(self, f"{line}_row", row)
        self.origins[line] = origin
        self._update()

    def _draw(self) -> None:
        for line, canvas in self.canvases.items():
            canvas.delete("line")
            top, bottom = self.zones[line]
            width = self._widths[line]
            for other in ("tip", "root"):
                row = getattr(self, f"{other}_row")
                if row is None or not top <= row < bottom:
                    continue
                y = row - top
                tags = ("line", f"{other}_line")
                dash = () if self.origins[other] in CONFIRMABLE else DASH
                canvas.create_line(0, y, width, y, fill=SHADOW, width=4, dash=dash, tags=tags)
                canvas.create_line(0, y, width, y, fill=LINE_COLORS[other], width=2, dash=dash, tags=tags)

    def _update(self) -> None:
        self._draw()
        for line, label in self.row_labels.items():
            row = getattr(self, f"{line}_row")
            label.configure(text=NOT_PLACED if row is None
                            else f"fila {round(row)} · {ORIGINS[self.origins[line]]}")
        ok_root, ok_tip = self.confirmable("root"), self.confirmable("tip")
        for button, ok in ((self.confirm_both_button, ok_root and ok_tip), (self.confirm_root_button, ok_root),
                           (self.confirm_tip_button, ok_tip)):
            button.state(["!disabled"] if ok else ["disabled"])
        for line, button in self.use_buttons.items():
            button.state(["!disabled"] if self.can_use(line) else ["disabled"])

    # --- cerrar ---

    def _confirm(self, which: str) -> None:
        """«both», «root» o «tip»: devuelve las filas confirmadas (la otra, None)."""
        wants_root, wants_tip = which in ("both", "root"), which in ("both", "tip")
        if (wants_root and not self.confirmable("root")) or (wants_tip and not self.confirmable("tip")):
            return
        self._close((self.root_row if wants_root else None, self.tip_row if wants_tip else None))

    def _cancel(self) -> None:
        self._close(None)

    def _close(self, result: tuple | None) -> None:
        self.result = result
        on_close, self.on_close = self.on_close, None
        self.destroy()
        if on_close is not None:
            on_close(result)

    def destroy(self) -> None:
        for canvas in self.canvases.values():
            try:
                canvas.delete("all")
            except tk.TclError:
                pass
        self._images.clear()
        super().destroy()
