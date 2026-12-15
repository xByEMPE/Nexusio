"""Importar de Nexus App: carpetas de fotos de la tarjeta + archivos de resultado (JSON) → carpeta
ordenada de la turbina en la PC (Single Stop).

Las fotos de la tarjeta no se tocan: `organize_nexus` las copia a `<destino>/<turbina>/A|B|C/<cara>/`.
El trabajo corre en un hilo (`app.run_async`) y solo informa por `_report`, que encola; la cola se
lee en el hilo de Tk con `after()`, como en el procesamiento (Tk no es seguro entre hilos).
"""
from __future__ import annotations

import queue
import threading
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, ttk
from typing import Callable

from nexus_desktop.config import resolve_exiftool
from nexus_desktop.domain.exif import ExifTimeout, read_exif_batch
from nexus_desktop.singlestop.excel_source import SourceError
from nexus_desktop.singlestop.nexus_source import is_result_json, read_flights
from nexus_desktop.singlestop.organize import find_card_id_photo, organize_nexus
from nexus_desktop.ui.theme import TOKENS

POLL_MS = 100
TITLE = "Importar de Nexus App"
INTRO = ("Elige las carpetas de fotos de la tarjeta (una por vuelo), sus archivos de resultado y la "
         "carpeta de la PC donde se guardará la turbina. Las fotos de la tarjeta no se modifican: se copian.")
CHOOSE_ALL = "Falta elegir: {what}."
EXIFTOOL_MISSING = ("No se encontró exiftool, necesario para leer la hora de las fotos. Indica su ruta en "
                    "la variable NEXUS_EXIFTOOL o agrégalo al PATH.")
IMPORTING = "Importando…"
CANCELLING = "Cancelando… se termina el archivo en curso."
LIST_ROWS = 4


def error_text(exc: Exception) -> str:
    if isinstance(exc, (SourceError, ExifTimeout)):  # ya son mensajes en español
        return str(exc)
    if isinstance(exc, OSError):
        return f"No se pudieron leer o copiar los archivos: {exc}"
    return f"No se pudo importar ({type(exc).__name__}): {exc}"


class NexusImportDialog(tk.Toplevel):
    def __init__(self, master, app, on_done: Callable[[Path], None]) -> None:
        super().__init__(master)
        self.app = app
        self.on_done = on_done
        self.card_folders: list[Path] = []
        self.json_paths: list[Path] = []
        self.dest: Path | None = None
        self.running = False
        self._closed = False
        self._cancel = threading.Event()
        self._queue: queue.SimpleQueue = queue.SimpleQueue()
        self._poll_job: str | None = None

        self.title(TITLE)
        self.configure(background=TOKENS["background"])
        self.resizable(True, False)
        self.protocol("WM_DELETE_WINDOW", self.cancel)

        body = ttk.Frame(self, padding=24)
        body.pack(fill="both", expand=True)
        ttk.Label(body, text=TITLE, style="Title.TLabel").pack(anchor="w")
        ttk.Label(body, text=INTRO, style="Muted.TLabel", wraplength=560, justify="left").pack(
            anchor="w", pady=(4, 0))

        footer = ttk.Frame(body)
        footer.pack(side="bottom", fill="x", pady=(16, 0))
        self.cancel_button = ttk.Button(footer, text="Cancelar", command=self.cancel)
        self.cancel_button.pack(side="left")
        self.import_button = ttk.Button(footer, text="Importar", style="Accent.TButton", command=self.start)
        self.import_button.pack(side="right")

        panel = ttk.Frame(body, style="Panel.TFrame", padding=20)
        panel.pack(fill="both", expand=True, pady=(16, 0))
        panel.columnconfigure(0, weight=1)

        ttk.Label(panel, text="Carpetas de fotos de la tarjeta", style="Panel.TLabel").grid(
            row=0, column=0, columnspan=2, sticky="w")
        self.folder_tree = self._list(panel, row=1)
        self.add_folder_button = ttk.Button(panel, text="Añadir carpeta de fotos", command=self._add_folder)
        self.add_folder_button.grid(row=1, column=1, sticky="ne", padx=(8, 0), pady=(4, 0))

        ttk.Label(panel, text="Archivos de resultado (se añaden solos los que están junto a las fotos)",
                  style="Panel.TLabel").grid(row=2, column=0, columnspan=2, sticky="w", pady=(16, 0))
        self.json_tree = self._list(panel, row=3)
        self.add_json_button = ttk.Button(panel, text="Añadir archivos de resultado", command=self._add_json)
        self.add_json_button.grid(row=3, column=1, sticky="ne", padx=(8, 0), pady=(4, 0))

        ttk.Label(panel, text="Carpeta de destino en la PC", style="Panel.TLabel").grid(
            row=4, column=0, columnspan=2, sticky="w", pady=(16, 0))
        self.dest_label = ttk.Label(panel, text="Ninguna carpeta elegida", style="Panel.TLabel",
                                    wraplength=420, justify="left")
        self.dest_label.grid(row=5, column=0, sticky="ew", pady=(4, 0))
        self.dest_button = ttk.Button(panel, text="Elegir carpeta…", command=self._choose_dest)
        self.dest_button.grid(row=5, column=1, sticky="e", padx=(8, 0), pady=(4, 0))

        self.progress_bar = ttk.Progressbar(body, orient="horizontal", mode="determinate", maximum=100)
        self.progress_bar.pack(fill="x", pady=(16, 0))
        self.status_label = ttk.Label(body, text="", style="Muted.TLabel", wraplength=560, justify="left")
        self.status_label.pack(anchor="w", pady=(8, 0))

        self._update_buttons()
        self.transient(master.winfo_toplevel())
        # Si aún no se ve, la captura se hace al aparecer la ventana.
        self.bind("<Map>", lambda e: str(e.widget) == str(self) and self._grab(), add="+")
        self._grab()
        self.add_folder_button.focus_set()

    def _list(self, parent, row: int) -> ttk.Treeview:
        tree = ttk.Treeview(parent, columns=("path",), show="", selectmode="none", height=LIST_ROWS)
        tree.column("path", width=420, anchor="w")
        tree.grid(row=row, column=0, sticky="ew", pady=(4, 0))
        return tree

    def _grab(self) -> None:
        """Modal: mientras está abierto, la pantalla de debajo no recibe clics."""
        try:
            self.grab_set()
        except tk.TclError:  # la ventana aún no se ve (o la raíz está oculta, en las pruebas)
            pass

    # --- elegir ---

    def _add_folder(self) -> None:
        path = filedialog.askdirectory(parent=self, title="Elige una carpeta de fotos de la tarjeta", mustexist=True)
        if not path:
            return
        folder = Path(path)
        if folder not in self.card_folders:
            self.card_folders.append(folder)
            self.folder_tree.insert("", "end", values=(str(folder),))
        try:
            found = sorted(p for p in folder.glob("*.json") if p.is_file() and is_result_json(p))
        except OSError:
            found = []
        for p in found:
            self._add_json_path(p)
        self._update_buttons()

    def _add_json(self) -> None:
        paths = filedialog.askopenfilenames(parent=self, title="Elige los archivos de resultado de Nexus App",
                                            filetypes=[("Resultados de Nexus App", "*.json"),
                                                       ("Todos los archivos", "*.*")])
        for p in paths or ():
            self._add_json_path(Path(p))
        self._update_buttons()

    def _add_json_path(self, path: Path) -> None:
        if path not in self.json_paths:
            self.json_paths.append(path)
            self.json_tree.insert("", "end", values=(str(path),))

    def _choose_dest(self) -> None:
        path = filedialog.askdirectory(parent=self, title="Elige la carpeta de destino en la PC", mustexist=True)
        if path:
            self.dest = Path(path)
            self.dest_label.configure(text=str(self.dest))
        self._update_buttons()

    def _missing(self) -> list[str]:
        missing = []
        if not self.card_folders:
            missing.append("una carpeta de fotos")
        if not self.json_paths:
            missing.append("un archivo de resultado")
        if self.dest is None:
            missing.append("la carpeta de destino")
        return missing

    def _update_buttons(self) -> None:
        idle = not self.running
        for button in (self.add_folder_button, self.add_json_button, self.dest_button):
            button.state(["!disabled"] if idle else ["disabled"])
        self.import_button.state(["!disabled"] if idle and not self._missing() else ["disabled"])
        self.cancel_button.state(["disabled"] if self.running and self._cancel.is_set() else ["!disabled"])

    # --- importar ---

    def start(self) -> None:
        if self.running:
            return
        missing = self._missing()
        if missing:
            self._set_status(CHOOSE_ALL.format(what=", ".join(missing)), TOKENS["critical"])
            return
        exiftool = resolve_exiftool()
        if exiftool is None:
            self._set_status(EXIFTOOL_MISSING, TOKENS["critical"])
            return
        self._cancel = threading.Event()
        cancel, cards, jsons, dest = self._cancel, list(self.card_folders), list(self.json_paths), self.dest
        report = self._report

        def work():
            flights = read_flights(jsons)
            id_photo = find_card_id_photo(flights, cards)
            return organize_nexus(flights, cards, jsons, dest, id_photo, read_exif_batch, exiftool, report, cancel)

        self.running = True
        self.progress_bar.configure(value=0)
        self._set_status(IMPORTING, TOKENS["text_muted"])
        self._update_buttons()
        self.app.run_async(work, self._done, self._failed)
        self._schedule_poll()

    def _report(self, message: str, fraction: float) -> None:
        """Lo llama `organize_nexus` desde el hilo de trabajo: solo encola."""
        self._queue.put((message, fraction))

    def _schedule_poll(self) -> None:
        if self._poll_job is None and not self._closed:
            self._poll_job = self.after(POLL_MS, self._poll_tick)

    def _poll_tick(self) -> None:
        self._poll_job = None
        self._poll()
        if self.running:
            self._schedule_poll()

    def _poll(self) -> None:
        while True:
            try:
                message, fraction = self._queue.get_nowait()
            except queue.Empty:
                return
            if self._closed:
                continue
            self.progress_bar.configure(value=max(0.0, min(1.0, fraction)) * 100)
            if not self._cancel.is_set():
                self._set_status(message, TOKENS["text_muted"])

    def _done(self, inspection) -> None:
        self.running = False
        if self._closed:
            return
        self._poll()
        folder = Path(inspection.folder)
        self.destroy()
        self.on_done(folder)

    def _failed(self, exc: Exception) -> None:
        self.running = False
        if self._closed:
            return
        self._poll()
        self.progress_bar.configure(value=0)
        self._set_status(error_text(exc), TOKENS["critical"])
        self._update_buttons()

    def cancel(self) -> None:
        """«Cancelar» o la «X»: con una importación en curso la detiene (termina el archivo en curso
        y el diálogo sigue abierto con el aviso); si no, cierra."""
        if self.running:
            self._cancel.set()
            self._set_status(CANCELLING, TOKENS["caution"])
            self._update_buttons()
            return
        self.destroy()

    def _set_status(self, text: str, color: str) -> None:
        self.status_label.configure(text=text, foreground=color)

    def destroy(self) -> None:
        if not self._closed:
            self._closed = True
            self._cancel.set()  # si se cierra con la pantalla, el hilo para en el próximo archivo
            if self._poll_job is not None:
                try:
                    self.after_cancel(self._poll_job)
                except tk.TclError:
                    pass
                self._poll_job = None
            try:
                self.grab_release()
            except tk.TclError:
                pass
        super().destroy()
