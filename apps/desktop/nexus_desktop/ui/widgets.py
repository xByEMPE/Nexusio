"""Widgets compartidos por las pantallas del módulo Hermes (estilo del tema NEXUS)."""
from __future__ import annotations

import tkinter as tk
from tkinter import filedialog, messagebox, ttk
from typing import Callable

from nexus_desktop.hermes.logsink import LEVEL_LABELS, LEVELS, LogEntry, UploadLog
from nexus_desktop.ui.theme import TOKENS, font

POLL_MS = 200
FILTERS = {
    "Todos los niveles": set(LEVELS),
    "Solo información": {"info"},
    "Solo éxitos": {"success"},
    "Solo avisos": {"warning"},
    "Solo errores": {"error"},
    "Avisos y errores": {"warning", "error"},
}
LEVEL_COLORS = {"info": TOKENS["text_muted"], "success": TOKENS["telemetry"],
                "warning": TOKENS["caution"], "error": TOKENS["critical"]}


def card(master, padding: int = 24) -> ttk.Frame:
    return ttk.Frame(master, style="Panel.TFrame", padding=padding)


def field(parent, row: int, label: str, show: str | None = None, width: int = 36, column: int = 0) -> ttk.Entry:
    """Etiqueta + campo en una rejilla de un panel; devuelve el Entry (la etiqueta queda asociada
    por orden de tabulación)."""
    ttk.Label(parent, text=label, style="Panel.TLabel").grid(row=row, column=column, sticky="w")
    entry = ttk.Entry(parent, width=width, show=show or "")
    entry.grid(row=row + 1, column=column, sticky="ew", pady=(4, 12))
    return entry


class LogPanel(ttk.Frame):
    """Panel de registro: niveles con color y marca de hora, filtro por nivel, «Copiar log» y
    «Guardar log…». Lee `UploadLog.entries` periódicamente (el log se escribe desde hilos de
    trabajo; los widgets solo se tocan en el hilo de Tk)."""

    def __init__(self, master, upload_log: UploadLog) -> None:
        super().__init__(master, style="Panel.TFrame", padding=10)
        self.upload_log = upload_log
        self._shown = 0
        self._after: str | None = None
        bar = ttk.Frame(self, style="Panel.TFrame", borderwidth=0)
        bar.pack(fill="x")
        ttk.Label(bar, text="Registro", style="Panel.TLabel", font=font(10, "bold")).pack(side="left")
        self.filter_combo = ttk.Combobox(bar, values=list(FILTERS), state="readonly", width=20)
        self.filter_combo.set("Todos los niveles")
        self.filter_combo.pack(side="left", padx=(12, 0))
        self.filter_combo.bind("<<ComboboxSelected>>", lambda _e: self.render_all())
        self.save_button = ttk.Button(bar, text="Guardar log…", command=self.save)
        self.save_button.pack(side="right")
        self.copy_button = ttk.Button(bar, text="Copiar log", command=self.copy)
        self.copy_button.pack(side="right", padx=(0, 8))
        self.path_label = ttk.Label(self, text="", style="Panel.Muted.TLabel", font=font(8))
        self.path_label.pack(fill="x", pady=(4, 0))

        body = ttk.Frame(self, style="Panel.TFrame", borderwidth=0)
        body.pack(fill="both", expand=True, pady=(6, 0))
        self.text = tk.Text(body, height=6, wrap="word", state="disabled", relief="flat", borderwidth=0,
                            background=TOKENS["raised"], foreground=TOKENS["text"], font=font(9),
                            highlightthickness=1, highlightbackground=TOKENS["border"],
                            highlightcolor=TOKENS["accent"], insertbackground=TOKENS["text"],
                            selectbackground=TOKENS["accent_button"], padx=8, pady=6)
        scroll = ttk.Scrollbar(body, orient="vertical", command=self.text.yview)
        self.text.configure(yscrollcommand=scroll.set)
        self.text.pack(side="left", fill="both", expand=True)
        scroll.pack(side="right", fill="y")
        for level, color in LEVEL_COLORS.items():
            self.text.tag_configure(level, foreground=color)
            self.text.tag_configure(f"{level}_label", foreground=color, font=font(9, "bold"))
        self.text.tag_configure("time", foreground=TOKENS["text_subtle"])
        self._schedule()

    # --- contenido ---

    def _levels(self) -> set[str]:
        return FILTERS.get(self.filter_combo.get(), set(LEVELS))

    def _append(self, entry: LogEntry) -> None:
        self.text.insert("end", f"{entry.ts:%H:%M:%S} ", "time")
        self.text.insert("end", f"{LEVEL_LABELS[entry.level]:<5} ", f"{entry.level}_label")
        self.text.insert("end", entry.message + "\n", entry.level)

    def render_all(self) -> None:
        self.text.configure(state="normal")
        self.text.delete("1.0", "end")
        levels = self._levels()
        entries = list(self.upload_log.entries)
        for entry in entries:
            if entry.level in levels:
                self._append(entry)
        self._shown = len(entries)
        self.text.configure(state="disabled")
        self.text.see("end")

    def poll(self) -> None:
        """Agrega las entradas nuevas (se llama sola; las pruebas pueden llamarla)."""
        entries = list(self.upload_log.entries)
        if len(entries) > self._shown:
            levels = self._levels()
            self.text.configure(state="normal")
            for entry in entries[self._shown:]:
                if entry.level in levels:
                    self._append(entry)
            self._shown = len(entries)
            self.text.configure(state="disabled")
            self.text.see("end")
        path = self.upload_log.path
        self.path_label.configure(text=f"Archivo: {path}" if path else "")

    def _schedule(self) -> None:
        try:
            self._after = self.after(POLL_MS, self._tick)
        except tk.TclError:
            self._after = None

    def _tick(self) -> None:
        self._after = None
        self.poll()
        self._schedule()

    def destroy(self) -> None:
        if self._after is not None:
            try:
                self.after_cancel(self._after)
            except tk.TclError:
                pass
            self._after = None
        super().destroy()

    def displayed_text(self) -> str:
        return self.upload_log.text(self._levels())

    # --- acciones ---

    def copy(self) -> None:
        self.clipboard_clear()
        self.clipboard_append(self.displayed_text())

    def save(self, ask: Callable[..., str] | None = None) -> None:
        path = (ask or filedialog.asksaveasfilename)(parent=self, title="Guardar log", defaultextension=".log",
                   filetypes=[("Registro", "*.log"), ("Texto", "*.txt")], initialfile="hermes-subida.log")
        if not path:
            return
        try:
            self.upload_log.save_to(path, self._levels())
        except OSError as exc:
            messagebox.showerror("NEXUS", f"No se pudo guardar el log: {exc.strerror or exc}.", parent=self)
