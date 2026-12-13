"""«Subir todas»: sube la jornada (las máquinas listas del usuario) una tras otra.

Exige sesión, y que sea la de quien armó la jornada (`owner`): con otra cuenta no se sube. Cada
máquina se reconstruye desde el archivo de su carpeta (`ready.load_ready`), con la máquina de la
lista guardada, y se sube con el flujo de la pantalla de subida (`build_upload_plan` +
`upload_inspection`), que abre la inspección, sube fotos y tiras, registra cada pala, la posición
y cierra la máquina. `nexus.batch.upload_all` corre en un hilo de trabajo; el avance y el resultado
de cada máquina se encolan y se muestran en el hilo de Tk con `after()`. Una máquina subida sale de
la jornada; si se corta la conexión o la cuenta ya no puede cargar, se detiene y las que faltan
quedan en la jornada: volver a pulsar «Subir todas» continúa sin duplicar (índice de cada carpeta).
"""
from __future__ import annotations

import functools
import logging
import queue
import threading
from pathlib import Path
from tkinter import ttk

from nexus_desktop.config import resolve_exiftool
from nexus_desktop.nexus.batch import BatchResult, MachineGone, upload_all, workday_entries
from nexus_desktop.nexus.session import SessionLost
from nexus_desktop.nexus.uploader import upload_inspection
from nexus_desktop.storage import pending, project_cache, ready
from nexus_desktop.storage.local_index import LocalIndex
from nexus_desktop.ui.screens.base import Screen
from nexus_desktop.ui.screens.upload import (EXIFTOOL_MISSING, POLL_MS, RESUME_HINT, build_upload_plan,
                                             error_message, short_path)
from nexus_desktop.ui.theme import TOKENS

log = logging.getLogger(__name__)

TITLE = "Subir la jornada"
OTHER_OWNER = "Esta jornada es de {correo}; inicia sesión con esa cuenta para subirla."
NEED_LOGIN = "Inicia sesión para subir la jornada."
NOTHING = "No hay máquinas listas para subir en la jornada."
READY_TEXT = "Se suben {n} máquinas, una tras otra."
PROGRESS = "Subiendo {n} de {total}: {name}"
UPLOADING = "Subiendo"
ALL_DONE = "Jornada subida: {n} de {total} máquinas."
SOME_LEFT = ("Subidas {n} de {total} máquinas. Las demás siguen en la jornada con su estado; "
             "revísalas en la lista.")
CONTINUE = "Lo ya subido queda guardado: pulsa «Subir todas» y se continúa sin duplicar nada."
STOPPED = "La subida se detuvo en {name}: {reason} Las que faltan siguen en la jornada."
CANCELLED = "Subida cancelada. " + CONTINUE
FAILED = "No se pudo completar la subida de la jornada. " + CONTINUE
PATH_LIMIT = 44


class WorkdayUploadScreen(Screen):
    def __init__(self, master, app, owner: str = "") -> None:
        super().__init__(master, app)
        self.owner = (owner or app.workday_user()).casefold()
        self._queue: queue.SimpleQueue = queue.SimpleQueue()
        self._cancel = threading.Event()
        self._poll_job: str | None = None
        self.running = False
        self.log_lines: list[str] = []
        self._uploaded: list[str] = []  # carpetas ya subidas en esta corrida (las escribe el hilo)
        self._rows: dict[str, str] = {}  # clave de la carpeta -> item del árbol

        ttk.Label(self, text=TITLE, style="Title.TLabel").pack(anchor="w")
        self.status_label = ttk.Label(self, text="", wraplength=900, justify="left")
        self.status_label.pack(anchor="w", pady=(12, 6))
        self.detail_label = ttk.Label(self, text="", style="Muted.TLabel", wraplength=900, justify="left")
        self.detail_label.pack(anchor="w")
        self.progress_bar = ttk.Progressbar(self, orient="horizontal", mode="determinate", maximum=100)
        self.progress_bar.pack(fill="x", pady=(6, 0))

        footer = ttk.Frame(self)
        footer.pack(side="bottom", fill="x", pady=(12, 0))
        self.cancel_button = ttk.Button(footer, text="Cancelar", style="Danger.TButton", command=self.cancel)
        self.cancel_button.pack(side="left")
        self.upload_all_button = ttk.Button(footer, text="Subir todas", style="Accent.TButton", command=self.start)
        self.upload_all_button.pack(side="right")
        self.login_button = ttk.Button(footer, text="Iniciar sesión", command=self._login)
        self.home_button = ttk.Button(footer, text="Volver al inicio", command=self._home)
        self.home_button.pack(side="right", padx=(0, 8))

        box = ttk.Frame(self, style="Panel.TFrame", padding=12)
        box.pack(fill="both", expand=True, pady=(12, 0))
        self.tree = ttk.Treeview(box, columns=("machine", "folder", "status"), show="headings",
                                 selectmode="none", height=6)
        for key, title, width in (("machine", "Máquina", 220), ("folder", "Carpeta", 330), ("status", "Estado", 330)):
            self.tree.heading(key, text=title)
            self.tree.column(key, width=width, anchor="w", stretch=key == "status")
        self.tree.pack(fill="both", expand=True)
        self._load_entries()
        self._set_buttons(running=False)

    # --- jornada ---

    def _load_entries(self) -> None:
        self.entries = workday_entries(self.owner)
        self.tree.delete(*self.tree.get_children())
        self._rows = {}
        for entry in self.entries:
            label = " · ".join(x for x in (entry.project, entry.asset) if x)
            item = self.tree.insert("", "end", values=(label, short_path(Path(entry.folder), PATH_LIMIT),
                                                       pending.status_text(entry.status)))
            self._rows[pending.key(entry.folder)] = item

    def _set_row(self, folder: str, status: str) -> None:
        item = self._rows.get(pending.key(folder))
        if item is not None:
            self.tree.set(item, "status", status)

    def _blocker(self) -> str | None:
        """Por qué no se puede subir ahora (o None)."""
        if not self.entries:
            return NOTHING
        if not self.app.logged_in:
            return NEED_LOGIN
        if self.app.session.email.casefold() != self.owner:
            return OTHER_OWNER.format(correo=self.owner)
        return None

    def on_show(self) -> None:
        # Se llega pulsando «Subir todas» en el Inicio (o tras el login): se empieza ya.
        if self._blocker() is None:
            self.start()
        else:
            self._show_blocker()

    def _show_blocker(self) -> None:
        reason = self._blocker()
        self._set_status(reason, TOKENS["caution"] if reason != NOTHING else TOKENS["text_muted"])
        if reason != NOTHING:  # sin sesión o con otra cuenta: entrar con la del dueño
            self.login_button.pack(side="right", padx=(0, 8), before=self.home_button)
        self._set_buttons(running=False)

    # --- ciclo de la subida ---

    def start(self) -> None:
        if self.running:
            return
        self._load_entries()
        if self._blocker() is not None:
            self._show_blocker()
            return
        exiftool = resolve_exiftool()
        if exiftool is None:
            self._set_status(EXIFTOOL_MISSING, TOKENS["critical"])
            return
        self.login_button.pack_forget()
        self._cancel = threading.Event()
        cancel, session, entries = self._cancel, self.app.session, list(self.entries)
        total = len(entries)
        last_error: list[BaseException] = []
        put = self._queue.put
        uploaded = self._uploaded = []

        def on_result(result: BatchResult) -> None:
            if result.status is None:  # se anota aquí: sirve aunque la corrida termine con un fallo
                uploaded.append(result.folder)
            put(("result", result, None))

        def upload_one(entry: pending.PendingUpload):
            last_error.clear()  # solo cuenta el fallo de la máquina en la que se detuvo
            n = next(i for i, e in enumerate(entries, 1) if e is entry)
            put(("machine", PROGRESS.format(n=n, total=total, name=entry.asset or Path(entry.folder).name),
                 (entry.folder, n)))
            try:
                state = ready.load_ready(Path(entry.folder)).to_state()
                cached = project_cache.load(entry.user, entry.project_id)
                asset = next((a for a in cached.assets if a.id == entry.asset_id), None) if cached else None
                if asset is None:
                    raise MachineGone()
                state.project, state.asset = cached.project, asset
                plan = build_upload_plan(state)
                index = LocalIndex(Path(entry.folder))
                return upload_inspection(plan, session, index, exiftool,
                                         lambda message, fraction: put(("progress", message, (n, fraction))),
                                         cancel)
            except Exception as exc:
                last_error[:] = [exc]
                raise

        def work() -> tuple[list[BatchResult], BaseException | None]:
            results = upload_all(entries, upload_one, on_result, cancel)
            stopped = last_error[0] if results and results[-1].status == "interrupted" and last_error else None
            return results, stopped

        self.running = True
        self.progress_bar.configure(value=0)
        self._total = total
        self._set_status(READY_TEXT.format(n=total), TOKENS["text"])
        self._set_buttons(running=True)
        self.run_async(work, self._done, self._failed)
        self._schedule_poll()

    def _schedule_poll(self) -> None:
        if self._poll_job is None:
            self._poll_job = self.after(POLL_MS, self._poll_tick)

    def _poll_tick(self) -> None:
        self._poll_job = None
        self._poll()
        if self.running:
            self._schedule_poll()

    def _poll(self) -> None:
        while True:
            try:
                kind, message, extra = self._queue.get_nowait()
            except queue.Empty:
                return
            if kind == "machine":
                folder, n = extra
                self._log(message)
                self._set_row(folder, UPLOADING)
                self.progress_bar.configure(value=(n - 1) / max(1, self._total) * 100)
                if not self._cancel.is_set():
                    self._set_status(message, TOKENS["text"])
            elif kind == "progress":
                n, fraction = extra
                value = (n - 1 + max(0.0, min(1.0, fraction))) / max(1, self._total)
                self.progress_bar.configure(value=value * 100)
                self.detail_label.configure(text=message)
            else:  # resultado de una máquina
                result: BatchResult = message
                self._set_row(result.folder, result.message)
                self._log(f"{result.asset}: {result.message}")

    def _done(self, value: tuple[list[BatchResult], BaseException | None]) -> None:
        self._poll()
        self.running = False
        results, stopped = value
        # Antes de salir (también al login): lo subido no debe volver a la jornada desde la memoria.
        self._forget_uploaded_in_memory()
        if isinstance(stopped, SessionLost):  # se vuelve a entrar; lo subido queda guardado
            self.app.session_lost()
            return
        self.detail_label.configure(text="")
        uploaded = [r for r in results if r.status is None]
        total = self._total
        last = results[-1] if results else None
        if last is not None and last.status == "not_allowed":
            self._set_status(STOPPED.format(name=last.asset, reason=last.message), TOKENS["critical"])
        elif last is not None and last.status == "interrupted":
            self._set_status(STOPPED.format(name=last.asset, reason=_reason(stopped, last)), TOKENS["critical"])
        elif self._cancel.is_set():
            self._set_status(CANCELLED, TOKENS["caution"])
        elif len(uploaded) == total:
            self.progress_bar.configure(value=100)
            self._set_status(ALL_DONE.format(n=len(uploaded), total=total), TOKENS["telemetry"])
        else:
            self._set_status(SOME_LEFT.format(n=len(uploaded), total=total), TOKENS["caution"])
        self.entries = workday_entries(self.owner)
        self._set_buttons(running=False)

    def _failed(self, exc: Exception) -> None:
        self._poll()
        self.running = False
        log.warning("«Subir todas» falló (%s)", type(exc).__name__)
        self._forget_uploaded_in_memory()
        self._set_status(FAILED, TOKENS["critical"])
        self.entries = workday_entries(self.owner)
        self._set_buttons(running=False)

    def _forget_uploaded_in_memory(self) -> None:
        """Si la máquina en memoria (la de «Continuar la subida») ya se subió, se olvida su carpeta:
        si no, al volver al Inicio su guardado la devolvería a la jornada como «Lista para subir»."""
        state = self.app.state
        if state.wtg is None:
            return
        current = pending.key(state.wtg.path)
        if any(pending.key(folder) == current for folder in list(self._uploaded)):
            state.forget_folder()

    def cancel(self) -> None:
        if not self.running:
            return
        self._cancel.set()
        self.cancel_button.state(["disabled"])
        self._set_status("Cancelando… se termina el archivo en curso.", TOKENS["caution"])

    # --- presentación y navegación ---

    def _set_status(self, text: str, color: str) -> None:
        self.status_label.configure(text=text, foreground=color)

    def _log(self, message: str) -> None:
        self.log_lines.append(message)

    def _set_buttons(self, *, running: bool) -> None:
        can_upload = not running and bool(self.entries) and self._blocker() is None
        self.upload_all_button.state(["!disabled"] if can_upload else ["disabled"])
        self.cancel_button.state(["!disabled"] if running else ["disabled"])
        self.home_button.state(["disabled"] if running else ["!disabled"])

    def _login(self) -> None:
        if not self.running:
            self.app.show_login(next_screen=functools.partial(WorkdayUploadScreen, owner=self.owner),
                                email=self.owner)

    def _home(self) -> None:
        from nexus_desktop.ui.screens.start import StartScreen

        if not self.running:
            self.app.show(StartScreen)

    def on_hide(self) -> None:
        self._cancel.set()  # si se sale mientras sube, termina el archivo en curso y para
        if self._poll_job is not None:
            self.after_cancel(self._poll_job)
            self._poll_job = None


def _reason(exc: BaseException | None, last: BatchResult) -> str:
    """Por qué se detuvo (red, sesión, disco…), en español y sin el texto crudo de la excepción."""
    if exc is None:
        return f"{last.message}. {CONTINUE}"
    text = error_message(exc)
    return text.replace(RESUME_HINT, CONTINUE) if RESUME_HINT in text else text
