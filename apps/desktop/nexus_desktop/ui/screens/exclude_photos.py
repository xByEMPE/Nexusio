"""«Excluir fotos…» (Single Stop): casillas con las fotos de una cara para dejarlas fuera de la tira.

Las fotos excluidas no entran en la unión, pero siguen en la sección y se suben igual. Tienen que
quedar al menos 2 fotos en la tira. Las casillas usan su variable Tcl por omisión, sin variables de
Python (ver `Screen.on_hide`).
"""
from __future__ import annotations

import tkinter as tk
from pathlib import Path
from tkinter import ttk
from typing import Callable

from nexus_desktop.ui.theme import TOKENS

TITLE = "Excluir fotos de la tira"
INTRO = ("Marca las fotos de la {code} que no deben entrar en la tira y vuelve a unirla. Las fotos "
         "excluidas se suben igual.")
MIN_IN_STRIP = 2
TOO_FEW = "Deben quedar al menos 2 fotos en la tira: desmarca alguna."
LIST_HEIGHT = 320


class ExcludePhotosDialog(tk.Toplevel):
    def __init__(self, master, code: str, photos: list[Path], excluded: frozenset[Path],
                 on_accept: Callable[[frozenset[Path]], None]) -> None:
        super().__init__(master)
        self.photos = list(photos)
        self.on_accept = on_accept
        self.checks: dict[Path, ttk.Checkbutton] = {}

        self.title(TITLE)
        self.configure(background=TOKENS["background"])
        self.resizable(False, True)
        self.protocol("WM_DELETE_WINDOW", self.destroy)

        body = ttk.Frame(self, padding=24)
        body.pack(fill="both", expand=True)
        ttk.Label(body, text=TITLE, style="Title.TLabel").pack(anchor="w")
        ttk.Label(body, text=INTRO.format(code=code), style="Muted.TLabel", wraplength=420,
                  justify="left").pack(anchor="w", pady=(4, 0))

        footer = ttk.Frame(body)
        footer.pack(side="bottom", fill="x", pady=(16, 0))
        self.cancel_button = ttk.Button(footer, text="Cancelar", command=self.destroy)
        self.cancel_button.pack(side="left")
        self.accept_button = ttk.Button(footer, text="Unir de nuevo", style="Accent.TButton", command=self._accept)
        self.accept_button.pack(side="right")
        self.status_label = ttk.Label(body, text="", foreground=TOKENS["critical"], wraplength=420,
                                      justify="left")
        self.status_label.pack(side="bottom", anchor="w", pady=(8, 0))

        panel = ttk.Frame(body, style="Panel.TFrame", padding=8)
        panel.pack(fill="both", expand=True, pady=(16, 0))
        canvas = tk.Canvas(panel, height=LIST_HEIGHT, width=380, background=TOKENS["surface"],
                           highlightthickness=0, borderwidth=0)
        scroll = ttk.Scrollbar(panel, orient="vertical", command=canvas.yview)
        canvas.configure(yscrollcommand=scroll.set)
        scroll.pack(side="right", fill="y")
        canvas.pack(side="left", fill="both", expand=True)
        rows = ttk.Frame(canvas, style="Panel.TFrame")
        canvas.create_window(0, 0, window=rows, anchor="nw")
        rows.bind("<Configure>", lambda _e: canvas.configure(scrollregion=canvas.bbox("all")))
        for path in self.photos:
            check = ttk.Checkbutton(rows, text=path.name, command=self._update)
            check.pack(anchor="w", pady=1)
            self.setvar(str(check.cget("variable")), "1" if path in excluded else "0")
            self.checks[path] = check
        self._update()

        self.transient(master.winfo_toplevel())
        # Si aún no se ve, la captura se hace al aparecer la ventana.
        self.bind("<Map>", lambda e: str(e.widget) == str(self) and self._grab(), add="+")
        self._grab()
        self.accept_button.focus_set()

    def _grab(self) -> None:
        """Modal: mientras está abierto, la pantalla de debajo no recibe clics."""
        try:
            self.grab_set()
        except tk.TclError:  # la ventana aún no se ve (o la raíz está oculta, en las pruebas)
            pass

    def selected(self) -> frozenset[Path]:
        """Fotos marcadas para excluir."""
        return frozenset(p for p, check in self.checks.items() if check.instate(["selected"]))

    def _enough_left(self) -> bool:
        return len(self.photos) - len(self.selected()) >= MIN_IN_STRIP

    def _update(self) -> None:
        ok = self._enough_left()
        self.accept_button.state(["!disabled"] if ok else ["disabled"])
        self.status_label.configure(text="" if ok else TOO_FEW)

    def _accept(self) -> None:
        if not self._enough_left():
            return
        excluded = self.selected()
        self.destroy()
        self.on_accept(excluded)
