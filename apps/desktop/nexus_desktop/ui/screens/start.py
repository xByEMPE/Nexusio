"""Inicio (sin sesión): panel «Proyecto», «Importar carpeta WTG» y la lista de inspecciones locales.

El técnico trabaja sin conexión con la lista del proyecto guardada en disco: el panel «Proyecto»
muestra el proyecto en curso (el último elegido por el último usuario) y la fecha de su lista;
«Descargar lista» (con sesión; si no, antes el login) baja los proyectos donde puede cargar, se
elige uno si hay varios y se guardan sus turbinas. Sin lista guardada no se puede importar.
La máquina se elige al importar la carpeta; la sesión solo hace falta para descargar y subir.
La «Jornada» muestra las máquinas del último usuario («Lista para subir») y las subidas a medias
(y las entradas anteriores, sin usuario); la jornada de otra cuenta no aparece. «Subir» reconstruye
la elegida desde el archivo de su carpeta, con la máquina de la lista guardada, y abre la subida;
«Subir todas» sube una tras otra las que tienen máquina (ui/screens/workday_upload.py). «Quitar de
la lista» solo borra la entrada: nunca toca las fotos, las tiras ni el JSON del técnico. Una máquina
con fotos que no se pudieron leer («Algunas fotos no se subieron») nunca se cierra sola: «Cerrar sin
esas fotos» pide a NEXUS que la cierre igual (NEXUS sigue exigiendo las caras de las palas requeridas).
"""
from __future__ import annotations

import functools
import logging
from pathlib import Path
from tkinter import ttk

from nexus_desktop.domain.completeness import missing_text
from nexus_desktop.nexus import batch
from nexus_desktop.nexus.batch import workday_entries
from nexus_desktop.nexus.projects import (NO_PROJECTS_TEXT, InspectionClosed, InspectionDeleting, InspectionIncomplete,
                                          InspectionLocked, Project, ServerRejected, UploadNotAllowed,
                                          close_inspection, list_assets, list_projects, resolve_inspection)
from nexus_desktop.nexus.session import SessionLost
from nexus_desktop.storage import pending, project_cache, ready
from nexus_desktop.storage.local_index import LocalIndex
from nexus_desktop.ui.screens.base import Screen
from nexus_desktop.ui.screens.import_ import NO_LIST
from nexus_desktop.ui.screens.upload import short_path
from nexus_desktop.ui.theme import TOKENS

NO_PENDING = "No hay máquinas en la jornada."
INTRO = ("Trabaja sin conexión con la lista del proyecto descargada: importa la carpeta de una "
         "turbina, márcala y procésala. La sesión solo hace falta para descargar la lista y para subir.")
LOADING = "Preparando la inspección guardada…"
LOAD_ERROR = "No se pudo leer la inspección guardada. Abre la carpeta de nuevo con «Importar carpeta WTG»."
LIST_ERROR = "No se pudo actualizar la lista de inspecciones pendientes."
NO_DATA = "Sin datos guardados: vuelve a importar la carpeta"
NO_MACHINE = "Sin máquina elegida: vuelve a importar la carpeta"
OTHER_USER = ("Esta máquina está en la jornada de otra cuenta: inicia sesión con esa cuenta para "
              "subirla.")
MACHINE_GONE = ("La máquina de esta inspección no está en la lista del proyecto guardada. Descarga la "
                "lista de nuevo o vuelve a importar la carpeta.")
PROJECT_TEXT = "Proyecto: {name}"
DOWNLOADING = "Descargando la lista…"
CHOOSE_PROJECT = "Elige el proyecto y pulsa «Usar este proyecto»."
DOWNLOAD_ERROR = "No se pudo descargar la lista. Revisa la conexión e inténtalo de nuevo."
CACHE_SAVE_ERROR = "No se pudo guardar la lista en el disco. Revisa el espacio y los permisos."
SAVE_FAILED = "No se pudo guardar el trabajo actual."
CLOSE_PARTIAL = "Cerrar sin esas fotos"
CLOSING = "Cerrando la máquina en NEXUS…"
CLOSED_PARTIAL = "{machine}: carga cerrada en NEXUS sin las fotos que no se pudieron leer."
CLOSE_FAILED = "No se pudo cerrar la máquina en NEXUS. Revisa la conexión e inténtalo de nuevo."
log = logging.getLogger(__name__)
PATH_LIMIT = 44  # caracteres de la ruta que caben en la columna «Carpeta»


class StartScreen(Screen):
    def __init__(self, master, app) -> None:
        super().__init__(master, app)
        self._pending_rows: dict[str, str] = {}
        self._gen = 0  # descarta lecturas de una inspección elegida antes

        ttk.Label(self, text="Inicio", style="Title.TLabel").pack(anchor="w")

        panel = ttk.Frame(self, style="Panel.TFrame", padding=20)
        panel.pack(fill="x", pady=(16, 0))
        ttk.Label(panel, text=INTRO, style="Panel.Muted.TLabel", wraplength=720, justify="left").pack(
            anchor="w")
        self._build_project_panel(panel)
        self.import_button = ttk.Button(panel, text="Importar carpeta WTG", style="Accent.TButton",
                                        command=self._import)
        self.import_button.pack(anchor="w", pady=(16, 0))

        box = ttk.Frame(self, style="Panel.TFrame", padding=16)
        box.pack(fill="both", expand=True, pady=(16, 0))
        head = ttk.Frame(box, style="Panel.TFrame", borderwidth=0, relief="flat")
        head.pack(fill="x")
        ttk.Label(head, text="Jornada", style="Panel.TLabel").pack(side="left")
        # «Subir todas»: las máquinas de la jornada con máquina elegida, una tras otra.
        self.upload_all_button = ttk.Button(head, text="Subir todas", style="Accent.TButton",
                                            command=self._upload_all)
        self.upload_pending_button = ttk.Button(head, text="Subir", command=self._upload_pending)
        self.remove_pending_button = ttk.Button(head, text="Quitar de la lista", command=self._remove_pending)
        # Entradas sin JSON, o anteriores a la jornada (sin máquina): no se pueden subir, se reimportan.
        self.reimport_button = ttk.Button(head, text="Abrir carpeta para reimportar", command=self._reimport)
        # Inspección procesada en esta sesión que aún no se subió (p. ej. se volvió desde la subida).
        self.resume_button = ttk.Button(head, text="Continuar la subida", command=self._resume_upload)
        # Máquina con fotos ilegibles («partial») de la jornada del usuario: se cierra sin ellas.
        self.close_partial_button = ttk.Button(head, text=CLOSE_PARTIAL, command=self._close_partial)
        if self._can_resume():
            self.resume_button.configure(text=f"Continuar la subida de {self._resume_name()}")
            self.resume_button.pack(side="right", padx=(8, 0))
        self.no_pending_label = ttk.Label(box, text=NO_PENDING, style="Panel.Muted.TLabel")
        self.pending_tree = ttk.Treeview(box, columns=("folder", "inspection", "status"), show="headings",
                                         selectmode="browse", height=5)
        for key, title, width in (("folder", "Carpeta", 380), ("inspection", "Turbina / destino", 240),
                                  ("status", "Estado", 200)):
            self.pending_tree.heading(key, text=title)
            self.pending_tree.column(key, width=width, anchor="w", stretch=key == "folder")
        self.pending_tree.bind("<<TreeviewSelect>>", lambda _e: self._update_buttons())
        self.status_label = ttk.Label(box, text="", style="Panel.Muted.TLabel", wraplength=720, justify="left")
        self.status_label.pack(side="bottom", anchor="w", pady=(8, 0))
        # Confirmación cuando no se pudo guardar lo procesado y se va a cambiar de carpeta.
        self._on_discard = None
        self._no_data: set[str] = set()
        self._blocked: set[str] = set()
        self._partial: set[str] = set()
        self._closing = False
        self._can_upload_all = False
        self.confirm_row = ttk.Frame(box, style="Panel.TFrame")
        self.discard_button = ttk.Button(self.confirm_row, text="Descartar y continuar",
                                         style="Danger.TButton", command=self._discard)
        self.discard_button.pack(side="left")
        self.cancel_button = ttk.Button(self.confirm_row, text="Cancelar", command=self._cancel_discard)
        self.cancel_button.pack(side="left", padx=(8, 0))
        self._fill_pending()
        # Acceso discreto al módulo Hermes (tras una verificación de acceso).
        self.advanced_button = ttk.Button(self, text="⚙ Ajustes avanzados", style="Link.TButton",
                                          command=self.app.show_advanced_gate)
        self.advanced_button.pack(side="bottom", anchor="e", pady=(8, 0))

    # --- panel «Proyecto» ---

    def _build_project_panel(self, panel: ttk.Frame) -> None:
        box = ttk.Frame(panel, style="Panel.TFrame", borderwidth=0, relief="flat")
        box.pack(fill="x", pady=(14, 0))
        head = ttk.Frame(box, style="Panel.TFrame", borderwidth=0, relief="flat")
        head.pack(fill="x")
        self.project_label = ttk.Label(head, text="", style="Panel.TLabel", wraplength=560, justify="left")
        self.project_label.pack(side="left")
        self.download_button = ttk.Button(head, text="Descargar lista", command=self._download)
        self.download_button.pack(side="right")
        self.date_label = ttk.Label(box, text="", style="Panel.Muted.TLabel")
        self.date_label.pack(anchor="w")
        # Elección del proyecto (solo si hay varios donde se puede cargar).
        self.choose_row = ttk.Frame(box, style="Panel.TFrame", borderwidth=0, relief="flat")
        self.project_combo = ttk.Combobox(self.choose_row, state="readonly", width=48)
        self.project_combo.pack(side="left")
        self.use_project_button = ttk.Button(self.choose_row, text="Usar este proyecto",
                                             command=self._use_project)
        self.use_project_button.pack(side="left", padx=(8, 0))
        self.project_status = ttk.Label(box, text="", style="Panel.Muted.TLabel", wraplength=720,
                                        justify="left")
        self.project_status.pack(anchor="w", pady=(4, 0))
        self._projects: list[Project] = []
        self._show_project()

    def _show_project(self) -> None:
        cached = self.app.cached_project()
        self._has_list = cached is not None
        if cached is None:
            self.project_label.configure(text=NO_LIST, foreground=TOKENS["caution"])
            self.date_label.configure(text="")
        else:
            self.project_label.configure(text=PROJECT_TEXT.format(name=cached.project.name),
                                         foreground=TOKENS["text"])
            try:
                self.date_label.configure(text=project_cache.date_text(cached.downloaded_at))
            except ValueError:  # fecha ilegible en el archivo: se omite
                self.date_label.configure(text="")

    def _set_project_status(self, text: str, error: bool = False) -> None:
        self.project_status.configure(text=text,
                                      foreground=TOKENS["critical"] if error else TOKENS["text_muted"])

    def on_show(self) -> None:
        # «Descargar lista» sin sesión pasó por el login: al volver con sesión, se descarga.
        wanted, self.app.download_after_login = self.app.download_after_login, False
        if wanted and self.app.logged_in:
            self._download()

    def _download(self) -> None:
        if not self.app.logged_in:
            self.app.download_after_login = True
            self.app.show_login(next_screen=StartScreen)
            return
        self.choose_row.pack_forget()
        self.download_button.state(["disabled"])
        self._set_project_status(DOWNLOADING)
        session = self.app.session

        def fetch() -> list[Project]:
            session.access_token()  # renueva o lanza SessionLost antes de consultar
            return list_projects(session.client)

        self.run_async(fetch, self._projects_loaded, self._download_failed)

    def _download_failed(self, exc: Exception) -> None:
        self.download_button.state(["!disabled"])
        log.warning("No se pudo descargar la lista del proyecto (%s)", type(exc).__name__)
        self._set_project_status(str(exc) if isinstance(exc, UploadNotAllowed) else DOWNLOAD_ERROR, error=True)

    def _projects_loaded(self, projects: list[Project]) -> None:
        self._projects = projects
        if not projects:
            self.download_button.state(["!disabled"])
            self._set_project_status(NO_PROJECTS_TEXT, error=True)
            return
        if len(projects) == 1:
            self._download_assets(projects[0])
            return
        self.download_button.state(["!disabled"])
        self.project_combo.configure(values=[p.name for p in projects])
        ids = [p.id for p in projects]
        last = project_cache.last_project()
        self.project_combo.current(ids.index(last) if last in ids else 0)
        self.choose_row.pack(anchor="w", pady=(6, 0), before=self.project_status)
        self._set_project_status(CHOOSE_PROJECT)

    def _use_project(self) -> None:
        index = self.project_combo.current()
        if not 0 <= index < len(self._projects):
            return
        if not self.app.logged_in:  # la sesión se cerró mientras se elegía
            self._download()
            return
        self.choose_row.pack_forget()
        self._download_assets(self._projects[index])

    def _download_assets(self, project: Project) -> None:
        self.download_button.state(["disabled"])
        self._set_project_status(DOWNLOADING)
        session = self.app.session
        email = session.email

        def fetch():
            session.access_token()
            assets = list_assets(session.client, project.id)
            project_cache.save(email, project, assets)
            project_cache.set_last_user(email, project.id)

        def done(_result) -> None:
            self.download_button.state(["!disabled"])
            self._set_project_status("")
            self._show_project()
            self._update_buttons()

        def failed(exc: Exception) -> None:
            if isinstance(exc, OSError):
                self.download_button.state(["!disabled"])
                self._set_project_status(CACHE_SAVE_ERROR, error=True)
            else:
                self._download_failed(exc)

        self.run_async(fetch, done, failed)

    # --- inspección procesada en memoria ---

    def _can_resume(self) -> bool:
        s = self.app.state
        return bool(s.wtg is not None and s.sections and s.project is not None and s.asset is not None)

    def _resume_name(self) -> str:
        s = self.app.state
        return s.turbine_name or s.wtg.path.name

    def _resume_upload(self) -> None:
        if self._can_resume():
            self.app.show_upload()

    # --- lista de pendientes ---

    def _fill_pending(self) -> None:
        tree = self.pending_tree
        tree.delete(*tree.get_children())
        self._pending_rows = {}
        self._no_data = set()
        self._blocked = set()  # en eliminación o aprobada: ni subir ni reimportar, solo quitar
        self._partial = set()  # fotos ilegibles, del usuario y con máquina: «Cerrar sin esas fotos»
        self._entries: dict[str, pending.PendingUpload] = {}
        owner = self.app.workday_user().casefold()
        # La jornada es de quien la armó: solo las del último usuario (y las anteriores, sin usuario).
        items = [e for e in pending.load() if not e.user or e.user == owner]
        for entry in items:
            label = " · ".join(x for x in (entry.project, entry.asset) if x)
            has_data = ready.find_file(Path(entry.folder)) is not None
            if has_data and not entry.asset_id:
                self._recover_machine(entry)
            blocked = entry.status in pending.TERMINAL_STATUSES
            has_data = has_data and not blocked
            if blocked or (has_data and entry.asset_id):
                status = pending.status_text(entry.status)
            else:  # sin JSON, o anterior a la jornada (sin máquina): no se puede subir, se reimporta
                status = NO_DATA if not has_data else NO_MACHINE
            item = tree.insert("", "end", values=(short_path(Path(entry.folder), PATH_LIMIT), label, status))
            self._pending_rows[item] = entry.folder
            self._entries[item] = entry
            if blocked:
                self._blocked.add(item)
            elif not has_data or not entry.asset_id:
                self._no_data.add(item)
            if entry.status == "partial" and entry.project_id and entry.asset_id and entry.user == owner:
                self._partial.add(item)
        self._can_upload_all = bool(workday_entries(owner))  # alguna con máquina elegida y sus datos
        buttons = (self.remove_pending_button, self.reimport_button, self.upload_pending_button,
                   self.upload_all_button)
        for button in buttons:
            button.pack_forget()
        self.close_partial_button.pack_forget()  # solo con una fila «partial» elegida (_update_buttons)
        if items:
            self.no_pending_label.pack_forget()
            tree.pack(fill="x", pady=(6, 0))
            for button in buttons:
                button.pack(side="right", padx=(8, 0))
        else:
            tree.pack_forget()
            self.no_pending_label.pack(anchor="w", pady=(4, 0))
        self._update_buttons()

    def _selected_item(self) -> str | None:
        sel = self.pending_tree.selection()
        return sel[0] if sel else None

    def _selected_folder(self) -> str | None:
        item = self._selected_item()
        return self._pending_rows.get(item) if item else None

    def _update_buttons(self) -> None:
        item = self._selected_item()
        confirming = self.confirm_row.winfo_manager() != ""  # esperando «Descartar y continuar» / «Cancelar»
        # Con «Cerrar sin esas fotos» en curso no se sube, quita ni reimporta nada de la lista.
        busy = confirming or self._closing
        selected = item is not None and not busy
        has_data = selected and item not in self._no_data and item not in self._blocked
        self.remove_pending_button.state(["!disabled"] if selected else ["disabled"])
        self.upload_pending_button.state(["!disabled"] if has_data else ["disabled"])
        self.reimport_button.state(["!disabled"] if selected and not has_data and item not in self._blocked else ["disabled"])
        self.import_button.state(["disabled"] if confirming or not self._has_list else ["!disabled"])
        can_all = not busy and self._can_upload_all
        self.upload_all_button.state(["!disabled"] if can_all else ["disabled"])
        if item is not None and not confirming and item in self._partial:
            if self.close_partial_button.winfo_manager() == "":
                self.close_partial_button.pack(side="right", padx=(8, 0))
            self.close_partial_button.state(["disabled"] if self._closing else ["!disabled"])
        else:
            self.close_partial_button.pack_forget()

    def _set_status(self, text: str, error: bool = False) -> None:
        self.status_label.configure(text=text,
                                    foreground=TOKENS["critical"] if error else TOKENS["text_muted"])

    def _remove_pending(self) -> None:
        folder = self._selected_folder()
        if folder is None:
            return
        try:
            pending.remove(folder)
        except OSError:
            self._set_status(LIST_ERROR, error=True)
            return
        self._set_status("")
        self._fill_pending()

    def _recover_machine(self, entry: pending.PendingUpload) -> None:
        """Entrada anterior a la jornada (sin ids) con nombres de proyecto y máquina: si coinciden
        (normalizados) con un único proyecto de la lista guardada del usuario y una única máquina en
        él, se le asignan sus ids (y se guardan). Si no, queda sin máquina."""
        user = self.app.workday_user()
        if not (user and entry.project and entry.asset):
            return
        projects = [c for c in project_cache.list_cached(user) if _norm(c.project.name) == _norm(entry.project)]
        if len(projects) != 1:
            return
        assets = [a for a in projects[0].assets if _norm(a.name) == _norm(entry.asset)]
        if len(assets) != 1:
            return
        entry.project_id, entry.asset_id = projects[0].project.id, assets[0].id
        entry.user = entry.user or user.casefold()
        try:
            pending.save_status(Path(entry.folder), entry.project, entry.asset, entry.status,
                                project_id=entry.project_id, asset_id=entry.asset_id, user=entry.user)
        except OSError as exc:  # se usa igual en memoria; se reintenta al volver al Inicio
            log.warning("No se pudo guardar la máquina recuperada (%s)", type(exc).__name__)

    def _machine_of(self, entry: pending.PendingUpload):
        """Proyecto y máquina de una entrada de la jornada, de la lista guardada de su usuario."""
        user = entry.user or self.app.workday_user()
        cached = project_cache.load(user, entry.project_id) if user and entry.project_id else None
        asset = next((a for a in cached.assets if a.id == entry.asset_id), None) if cached else None
        return (cached.project, asset) if asset is not None else (None, None)

    def _upload_pending(self) -> None:
        """«Subir» una entrada de la lista: se reconstruye el estado desde el JSON de su carpeta
        (validado), con la máquina de la lista guardada, y se abre la subida; sin sesión, antes el
        login."""
        folder = self._selected_folder()
        item = self._selected_item()
        if folder is None or item in self._no_data | self._blocked:
            return
        state = self.app.state
        if self._can_resume() and _same(state.wtg.path, folder):
            self.app.show_upload()  # es la que está en memoria: se conserva tal cual
            return
        entry = self._entries[item]
        if entry.user and entry.user != self.app.workday_user().casefold():
            self._set_status(OTHER_USER, error=True)  # la jornada es de quien la armó
            return
        project, asset = self._machine_of(entry)
        if asset is None:
            self._set_status(MACHINE_GONE, error=True)
            return
        self._gen += 1
        gen = self._gen
        self.upload_pending_button.state(["disabled"])
        self._set_status(LOADING)

        def done(loaded: ready.ReadyInspection) -> None:
            if gen != self._gen:
                return

            def proceed() -> None:
                new = loaded.to_state()
                new.project, new.asset = project, asset
                self.app.state = new
                self.app.show_upload()

            self._guard_current(proceed)

        def failed(exc: Exception) -> None:
            if gen != self._gen:
                return
            self._update_buttons()
            self._set_status(str(exc) if isinstance(exc, ready.ReadyError) else LOAD_ERROR, error=True)

        self.run_async(lambda: ready.load_ready(Path(folder)), done, failed)

    def _close_partial(self) -> None:
        """«Cerrar sin esas fotos»: abre la inspección como la subida (idempotente; el servidor dice
        cuál es) y pide el cierre, en segundo plano. NEXUS sigue validando que estén las caras de las
        palas requeridas. Cerrada: sale de la jornada como una subida completa."""
        item = self._selected_item()
        if item is None or item not in self._partial or self._closing:
            return
        entry = self._entries[item]
        if not self.app.logged_in:
            self.app.show_login(next_screen=StartScreen, email=entry.user)
            return
        if self.app.session.email.casefold() != entry.user:
            self._set_status(OTHER_USER, error=True)
            return
        session = self.app.session
        self._closing = True
        self._update_buttons()
        self._set_status(CLOSING)

        def work() -> None:
            session.access_token()  # renueva o lanza SessionLost (lleva al login)
            insp = resolve_inspection(session.client, entry.project_id, entry.asset_id,
                                      LocalIndex(Path(entry.folder)))
            try:
                close_inspection(session.client, insp)
            except InspectionClosed:  # el cierre pudo llegar y perderse la respuesta: ya está cerrada
                pass
            batch.finish(entry)  # como una subida completa: sale de la jornada y queda cerrada

        # app.run_async (no Screen.run_async) para quitar el estado «cerrando» en todos los finales,
        # también con la sesión perdida o si la pantalla ya no es la actual.
        def done(_result) -> None:
            self._closing = False
            if not self.is_current:
                return
            self._fill_pending()
            self._set_status(CLOSED_PARTIAL.format(machine=entry.asset or Path(entry.folder).name))

        def failed(exc: Exception) -> None:
            self._closing = False
            if not self.is_current:
                return
            if isinstance(exc, SessionLost):
                self.app.session_lost()
                return
            log.warning("No se pudo cerrar la máquina sin las fotos ilegibles (%s)", type(exc).__name__)
            self._update_buttons()
            self._set_status(_close_error_text(exc), error=True)

        self.app.run_async(work, done, failed)

    def _upload_all(self) -> None:
        """«Subir todas»: lo procesado en memoria se guarda antes (queda en la jornada) y se abre la
        subida de la jornada; sin sesión, antes el login (con el correo del dueño)."""
        from nexus_desktop.ui.screens.workday_upload import WorkdayUploadScreen

        owner = self.app.workday_user()
        if not workday_entries(owner):
            return

        def proceed() -> None:
            if self.app.logged_in:
                self.app.show(WorkdayUploadScreen, owner=owner)
            else:
                self.app.show_login(next_screen=functools.partial(WorkdayUploadScreen, owner=owner), email=owner)

        self._guard_current(proceed)

    def _reimport(self) -> None:
        """Entrada sin datos guardados: abre su carpeta en «Importar» para marcarla y procesarla otra vez."""
        from nexus_desktop.ui.screens.import_ import ImportScreen

        folder = self._selected_folder()
        if folder is None:
            return
        path = Path(folder)
        if not path.is_dir():
            self._set_status(f"La carpeta {path.name} ya no existe: no se puede reimportar. "
                             "Puedes quitarla de la lista.", error=True)
            return

        def proceed() -> None:
            self.app.state.forget_folder()
            screen = self.app.show(ImportScreen)
            screen.load_folder(path)

        self._guard_current(proceed)

    # --- acciones ---

    def _guard_current(self, proceed) -> None:
        """Antes de reemplazar lo que hay en memoria, lo ya procesado se guarda en su carpeta (y
        queda en la lista): así no se pierde el trabajo de marcar y procesar. Si no se puede guardar
        (disco lleno, carpeta de solo lectura, datos no válidos) NO se continúa sin que el técnico
        lo confirme: «Descartar y continuar» o «Cancelar»."""
        state = self.app.state
        if not (state.wtg is not None and state.sections and state.blade_length_m):
            proceed()
            return
        try:
            ready.register_ready(state, keep_existing=True, user=self.app.workday_user())
        except ready.SAVE_ERRORS as exc:
            log.warning("No se pudo guardar la inspección antes de cambiar de carpeta (%s)", type(exc).__name__)
            self._ask_discard(f"{SAVE_FAILED} {ready.save_error_text(exc)}", proceed)
            return
        proceed()

    def _ask_discard(self, message: str, proceed) -> None:
        self._on_discard = proceed
        self._set_status(f"{message} ¿Descartar lo procesado y continuar, o cancelar?", error=True)
        self.confirm_row.pack(side="bottom", anchor="w", pady=(8, 0), before=self.status_label)
        self._update_buttons()
        self.cancel_button.focus_set()

    def _hide_confirm(self) -> None:
        self.confirm_row.pack_forget()
        self._on_discard = None
        self._update_buttons()

    def _discard(self) -> None:
        proceed = self._on_discard
        self._hide_confirm()
        self._set_status("")
        if proceed is not None:
            proceed()

    def _cancel_discard(self) -> None:
        self._hide_confirm()
        self._set_status("")

    def _import(self) -> None:
        from nexus_desktop.ui.screens.import_ import ImportScreen

        if not self._has_list:  # sin la lista del proyecto no hay máquinas que elegir
            return

        def proceed() -> None:
            self.app.state.forget_folder()  # carpeta nueva: marcas y tiras nuevas
            self.app.show(ImportScreen)

        self._guard_current(proceed)


def _close_error_text(exc: Exception) -> str:
    """Por qué no se cerró, en español (nunca el texto crudo de la excepción)."""
    if isinstance(exc, InspectionIncomplete):
        return missing_text(exc.missing) if exc.missing else pending.status_text("incomplete")
    if isinstance(exc, (InspectionClosed, UploadNotAllowed, InspectionLocked, InspectionDeleting, ServerRejected)):
        return str(exc)
    return CLOSE_FAILED


def _norm(name: str) -> str:
    """Nombre normalizado (minúsculas, solo letras y números), como en la detección de la máquina."""
    return "".join(c for c in name.casefold() if c.isalnum())


def _same(a, b) -> bool:
    import os

    return os.path.normcase(os.path.normpath(str(a))) == os.path.normcase(os.path.normpath(str(b)))
