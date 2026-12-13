"""Importación: elegir la carpeta WTG → leerla (scan_wtg, en segundo plano) → palas y caras
encontradas y la foto _ID → máquina (detectada por el nombre y confirmada) → longitud de pala (m)
→ marcado de punta y raíz.

La lista «Máquina» sale de la lista del proyecto guardada en disco (se trabaja sin conexión): las
turbinas no cerradas por NEXUS y que no están ya en la jornada del usuario con otra carpeta. La
máquina propuesta sale de `detect_turbine` (carpeta y etiqueta) sobre TODAS las turbinas de la
lista: si la detectada está cerrada o ya en la jornada, se dice y no se propone otra; el piloto la
confirma o elige otra.
Solo se continúa con la máquina completa: toda pala requerida con sus 4 caras.

Viene de `_show_import_dialog` del original, sin parque/número de WTG/modelo (ya los da la
máquina elegida) y sin mover carpetas: `scan_wtg` ya reconoce la estructura plana, así que la
carpeta del técnico no se toca.
"""
from __future__ import annotations

import math
from pathlib import Path
from tkinter import filedialog, ttk

from PIL import ImageTk

from nexus_desktop.domain.completeness import missing_sections, missing_text
from nexus_desktop.domain.marking import MarkingState
from nexus_desktop.domain.turbine_match import detect_turbine
from nexus_desktop.domain.wtg_folder import BLADES, FACES, WtgFolder, scan_wtg
from nexus_desktop.nexus.projects import Asset
from nexus_desktop.storage import pending
from nexus_desktop.ui import thumbnails
from nexus_desktop.ui.screens.base import Screen
from nexus_desktop.ui.theme import TOKENS

CHOOSE_FOLDER = "Elige la carpeta de la inspección de la turbina (WTG)."
READING = "Leyendo la carpeta…"
READ_ERROR = "No se pudo leer la carpeta. Comprueba que existe y que tienes permiso para abrirla."
NO_SECTIONS = ("No se encontraron fotos de palas en esta carpeta. Debe tener carpetas "
               "Blade A/B/C (o Pala A/B/C) con las caras LE, TE, PS y SS.")
NO_ID_PHOTO = "No se encontró la foto _ID en la carpeta."
NO_LIST = "Descarga la lista del proyecto con conexión antes de ir a campo."
NO_MACHINES = ("No quedan máquinas por cargar en la lista del proyecto: las cerradas por NEXUS y las "
               "que ya están en la jornada no se ofrecen.")
PROJECT_TEXT = "Proyecto: {name}"
DETECTED = "Detectada {reason}"
DETECTED_CLOSED = "{machine} ya está cerrada."
DETECTED_IN_WORKDAY = "{machine} ya está en la jornada."
CONFIRM = "Es la máquina correcta"
MIN_BLADE_LENGTH_M, MAX_BLADE_LENGTH_M = 5.0, 150.0
INVALID_LENGTH = "Escribe la longitud de la pala en metros, entre 5 y 150 (por ejemplo 61,5)."
OUT_OF_RANGE_LENGTH = ("La longitud de la pala debe estar entre 5 y 150 m y escribiste {text} m: revisa "
                       "que no sobre ni falte una cifra (escala todos los radios y las medidas).")
ID_PREVIEW_SIDE = 220


def _parse_number(text: str) -> float | None:
    """Número finito y positivo, con coma o punto decimal; si no, None."""
    value = text.strip().replace(",", ".")
    if not value or value.count(".") > 1 or not all(c.isdigit() or c == "." for c in value):
        return None
    try:
        number = float(value)
    except ValueError:
        return None
    return number if math.isfinite(number) and number > 0 else None


def parse_blade_length(text: str) -> float | None:
    """Longitud de pala en metros (5-150 m, con coma o punto decimal); si no, None."""
    number = _parse_number(text)
    return number if number is not None and MIN_BLADE_LENGTH_M <= number <= MAX_BLADE_LENGTH_M else None


def length_error(text: str) -> str:
    """Mensaje para lo escrito en la longitud ("" si está vacío o es válido)."""
    if not text.strip() or parse_blade_length(text) is not None:
        return ""
    if _parse_number(text) is not None:
        return OUT_OF_RANGE_LENGTH.format(text=text.strip())
    return INVALID_LENGTH


def _typing_allowed(proposed: str) -> bool:
    """Validación por tecla del original: solo dígitos y un separador decimal."""
    return all(c in "0123456789.," for c in proposed) and proposed.count(".") + proposed.count(",") <= 1


def _format_length(value: float) -> str:
    return f"{value:g}".replace(".", ",")


class ImportScreen(Screen):
    def __init__(self, master, app) -> None:
        super().__init__(master, app)
        self.wtg: WtgFolder | None = None
        self.id_photo: ImageTk.PhotoImage | None = None
        self._gen = 0  # descarta lecturas de una carpeta elegida antes
        self.cached = app.cached_project()  # lista del proyecto en disco (None: sin descargar)
        self.offered: list[Asset] = []      # máquinas de la lista que se ofrecen para esta carpeta
        self._detected: str | None = None   # id propuesto por detect_turbine
        self._manual = False                # el piloto eligió a mano: la etiqueta ya no la cambia
        self._confirmed: str | None = None  # id de la máquina marcada como correcta

        state = app.state
        ttk.Label(self, text="Importar carpeta WTG", style="Title.TLabel").pack(anchor="w")
        ttk.Label(self, text="Puedes trabajar sin conexión: la sesión solo hace falta al subir.",
                  style="Muted.TLabel").pack(anchor="w", pady=(4, 0))

        footer = ttk.Frame(self)
        footer.pack(side="bottom", fill="x", pady=(16, 0))
        self.back_button = ttk.Button(footer, text="Volver", command=self._back)
        self.back_button.pack(side="left")
        self.continue_button = ttk.Button(footer, text="Continuar al marcado", style="Accent.TButton",
                                          command=self._continue)
        self.continue_button.pack(side="right")
        self.continue_button.state(["disabled"])

        panel = ttk.Frame(self, style="Panel.TFrame", padding=20)
        panel.pack(fill="both", expand=True, pady=(16, 0))
        panel.columnconfigure(0, weight=1)

        form = ttk.Frame(panel, style="Panel.TFrame", borderwidth=0, relief="flat")
        form.grid(row=0, column=0, sticky="nsew")
        form.columnconfigure(0, weight=1)

        ttk.Label(form, text="Carpeta de la inspección", style="Panel.TLabel").grid(
            row=0, column=0, columnspan=2, sticky="w")
        self.folder_label = ttk.Label(form, text="Ninguna carpeta elegida", style="Panel.TLabel",
                                      wraplength=480, justify="left")
        self.folder_label.grid(row=1, column=0, sticky="ew", pady=(4, 0))
        self.browse_button = ttk.Button(form, text="Elegir carpeta…", command=self._browse)
        self.browse_button.grid(row=1, column=1, sticky="e", padx=(8, 0), pady=(4, 0))

        self.status_label = ttk.Label(form, text=CHOOSE_FOLDER, style="Panel.Muted.TLabel",
                                      wraplength=560, justify="left")
        self.status_label.grid(row=2, column=0, columnspan=2, sticky="w", pady=(8, 8))

        self.summary_tree = ttk.Treeview(form, columns=("blade", *FACES), show="headings",
                                         selectmode="none", height=len(BLADES))
        self.summary_tree.heading("blade", text="Pala")
        self.summary_tree.column("blade", width=110, anchor="w")
        for face in FACES:
            self.summary_tree.heading(face, text=face)
            self.summary_tree.column(face, width=70, anchor="center")
        self.summary_tree.grid(row=3, column=0, columnspan=2, sticky="ew")
        ttk.Label(form, text="Número de fotos por cara («—»: no hay).", style="Panel.Muted.TLabel").grid(
            row=4, column=0, columnspan=2, sticky="w", pady=(4, 0))

        # Máquina incompleta (falta alguna cara de una pala requerida): no se puede continuar.
        self.missing_label = ttk.Label(form, text="", style="Panel.TLabel", wraplength=560,
                                       justify="left", foreground=TOKENS["critical"])
        self.missing_label.grid(row=5, column=0, columnspan=2, sticky="w", pady=(8, 0))

        ttk.Label(form, text="Etiqueta de la turbina (sirve para detectar la máquina)", style="Panel.TLabel").grid(
            row=6, column=0, columnspan=2, sticky="w", pady=(16, 0))
        self.name_entry = ttk.Entry(form, width=36, validate="key",
                                    validatecommand=(self.register(self._name_typed), "%P"))
        self.name_entry.grid(row=7, column=0, sticky="w", pady=(4, 0))
        if state.turbine_name:
            self.name_entry.insert(0, state.turbine_name)

        ttk.Label(form, text="Longitud de pala (m)", style="Panel.TLabel").grid(
            row=9, column=0, columnspan=2, sticky="w", pady=(8, 0))
        # Sin StringVar: una variable Tk que el recolector libere en un hilo de trabajo bloquea
        # Tcl. Los cambios del texto se detectan en la validación por tecla.
        self.length_entry = ttk.Entry(form, width=14, validate="key",
                                      validatecommand=(self.register(self._length_typed), "%P"))
        self.length_entry.grid(row=10, column=0, sticky="w", pady=(4, 0))
        self.length_error = ttk.Label(form, text="", style="Panel.TLabel", wraplength=560,
                                      justify="left", foreground=TOKENS["critical"])
        self.length_error.grid(row=11, column=0, columnspan=2, sticky="w", pady=(4, 0))
        if state.blade_length_m:
            self.length_entry.insert(0, _format_length(state.blade_length_m))
        self.length_entry.bind("<Return>", lambda _e: self._continue())

        side = ttk.Frame(panel, style="Panel.TFrame", borderwidth=0, relief="flat")
        side.grid(row=0, column=1, sticky="n", padx=(24, 0))
        ttk.Label(side, text="Foto de identificación (_ID)", style="Panel.TLabel").pack(anchor="w")
        self.id_image_label = ttk.Label(side, style="Panel.TLabel")
        self.id_image_label.pack(anchor="w", pady=(6, 4))
        self.id_label = ttk.Label(side, text="—", style="Panel.Muted.TLabel", wraplength=ID_PREVIEW_SIDE,
                                  justify="left")
        self.id_label.pack(anchor="w")

        # Máquina: de la lista del proyecto guardada; se propone por el nombre y se confirma.
        ttk.Label(side, text="Máquina", style="Panel.TLabel").pack(anchor="w", pady=(16, 0))
        self.machine_status = ttk.Label(side, text="", style="Panel.Muted.TLabel", wraplength=ID_PREVIEW_SIDE + 40,
                                        justify="left")
        self.machine_status.pack(anchor="w", pady=(2, 4))
        self.machine_tree = ttk.Treeview(side, columns=("name", "site"), show="headings",
                                         selectmode="browse", height=6)
        self.machine_tree.heading("name", text="Máquina")
        self.machine_tree.heading("site", text="Parque")
        self.machine_tree.column("name", width=120, anchor="w")
        self.machine_tree.column("site", width=140, anchor="w")
        self.machine_tree.pack(anchor="w", fill="x")
        self.machine_tree.bind("<<TreeviewSelect>>", lambda _e: self._machine_selected())
        self.detected_label = ttk.Label(side, text="", style="Panel.Muted.TLabel",
                                        wraplength=ID_PREVIEW_SIDE + 40, justify="left")
        self.detected_label.pack(anchor="w", pady=(4, 0))
        # Sin variable de Python (ver Screen.on_hide): la casilla usa su variable Tcl por omisión.
        self.confirm_check = ttk.Checkbutton(side, text=CONFIRM, command=self._confirm_toggled)
        self.confirm_check.pack(anchor="w", pady=(6, 0))
        self._set_confirmed(False)
        self._show_machine_status()

    def on_show(self) -> None:
        state = self.app.state
        if state.wtg is not None:  # se vuelve del marcado: misma carpeta, sin releer
            self.folder_label.configure(text=str(state.wtg.path))
            self._set_name(state.turbine_name or state.wtg.path.name)
            self._show_wtg(state.wtg)
            if state.asset is not None and state.asset.id in {a.id for a in self.offered}:
                self._manual = True  # la máquina ya confirmada se conserva
                self._select(state.asset.id)
                self._confirmed = state.asset.id
                self._set_confirmed(True)
                self._update_continue()
        else:
            self.browse_button.focus_set()

    def on_hide(self) -> None:
        # La imagen Tk se libera aquí, en el hilo de Tk (ver MarkingScreen.on_hide).
        self.id_image_label.configure(image="")
        self.id_photo = None

    def _name_typed(self, _proposed: str) -> bool:
        # Tras la tecla el texto nuevo ya estará en el campo: se vuelve a proponer la máquina.
        self.after_idle(lambda: self.winfo_exists() and self._detect())
        return True

    def _length_typed(self, proposed: str) -> bool:
        if not _typing_allowed(proposed):
            return False
        # Tras la tecla el texto nuevo ya estará en el campo (si la pantalla sigue viva).
        self.after_idle(lambda: self.winfo_exists() and self._update_continue())
        return True

    # --- carpeta ---

    def _browse(self) -> None:
        path = filedialog.askdirectory(parent=self, title="Elige la carpeta WTG", mustexist=True)
        if path:
            self.load_folder(Path(path))

    def load_folder(self, path: Path) -> None:
        """Lee la carpeta en segundo plano (también lo usan las pruebas, sin diálogo)."""
        path = Path(path)
        self._gen += 1
        gen = self._gen
        self.wtg = None
        self.folder_label.configure(text=str(path))
        self._set_name(path.name)  # la turbina se llama como la carpeta, salvo que el técnico la cambie
        self._set_status(READING)
        self.summary_tree.delete(*self.summary_tree.get_children())
        self.missing_label.configure(text="")
        self._clear_id()
        self._fill_machines(None)
        self._update_continue()

        def done(wtg: WtgFolder) -> None:
            if gen == self._gen:
                self._show_wtg(wtg)

        def failed(_exc: Exception) -> None:
            if gen == self._gen:
                self._set_status(READ_ERROR, error=True)

        self.run_async(lambda: scan_wtg(path), done, failed)

    def _show_wtg(self, wtg: WtgFolder) -> None:
        self.wtg = wtg
        self.summary_tree.delete(*self.summary_tree.get_children())
        for blade in BLADES:
            faces = wtg.blades.get(blade, {})
            counts = [str(len(faces[f])) if faces.get(f) else "—" for f in FACES]
            self.summary_tree.insert("", "end", values=(f"Pala {blade}", *counts))

        sections = sum(1 for faces in wtg.blades.values() for f in faces.values() if f)
        photos = sum(len(f) for faces in wtg.blades.values() for f in faces.values())
        if not sections:
            self._set_status(NO_SECTIONS, error=True)
        else:
            self._set_status(f"Carpeta leída: {sections} secciones con {photos} fotos.")
        self._show_id(wtg)
        self._fill_machines(wtg)
        self._detect()

    def _set_name(self, text: str) -> None:
        self.name_entry.delete(0, "end")
        self.name_entry.insert(0, text)

    def _clear_id(self) -> None:
        self.id_photo = None
        self.id_image_label.configure(image="")
        self.id_label.configure(text="—", foreground=TOKENS["text_muted"])

    def _show_id(self, wtg: WtgFolder) -> None:
        self._clear_id()
        if wtg.id_photo is None:
            self.id_label.configure(text=NO_ID_PHOTO, foreground=TOKENS["caution"])
            return
        self.id_label.configure(text=wtg.id_photo.name, foreground=TOKENS["text_muted"])
        gen, path = self._gen, wtg.id_photo

        def load():
            shown = thumbnails.load_display(path, thumbnails.cache_dir())
            image = shown.image.copy()
            image.thumbnail((ID_PREVIEW_SIDE, ID_PREVIEW_SIDE))
            return image

        def done(image) -> None:
            if gen == self._gen and self.wtg is wtg:
                self.id_photo = ImageTk.PhotoImage(image, master=self)
                self.id_image_label.configure(image=self.id_photo)

        def failed(_exc: Exception) -> None:
            if gen == self._gen and self.wtg is wtg:
                self.id_label.configure(text=f"{path.name} (no se pudo abrir la foto)",
                                        foreground=TOKENS["caution"])

        self.run_async(load, done, failed)

    # --- máquina ---

    def _offered_for(self, wtg: WtgFolder | None) -> list[Asset]:
        """Turbinas de la lista no cerradas y que no están ya en la jornada del usuario con otra
        carpeta (la misma carpeta se puede volver a importar)."""
        if self.cached is None or wtg is None:
            return []
        user = self.app.workday_user().casefold()
        folder = pending.key(wtg.path)
        taken = {e.asset_id for e in pending.load()
                 if e.asset_id and e.user == user and pending.key(e.folder) != folder}
        return [a for a in self.cached.assets if not a.closed and a.id not in taken]

    def _fill_machines(self, wtg: WtgFolder | None) -> None:
        self.offered = self._offered_for(wtg)
        self._detected, self._manual, self._confirmed = None, False, None
        self._set_confirmed(False)
        self.detected_label.configure(text="")
        self.machine_tree.delete(*self.machine_tree.get_children())
        for a in self.offered:
            self.machine_tree.insert("", "end", iid=a.id, values=(a.name, a.site_name))
        self._show_machine_status()
        self._machine_changed()

    def _show_machine_status(self) -> None:
        if self.cached is None:
            text, color = NO_LIST, TOKENS["critical"]
        elif self.wtg is not None and not self.offered:
            text, color = NO_MACHINES, TOKENS["caution"]
        else:
            text, color = PROJECT_TEXT.format(name=self.cached.project.name), TOKENS["text_muted"]
        self.machine_status.configure(text=text, foreground=color)

    def _detect(self) -> None:
        """Propone la máquina por el nombre de la carpeta y la etiqueta (salvo que el piloto ya
        haya elegido a mano)."""
        if self.wtg is not None and not self._manual:
            # Sobre todas las turbinas: con la lista filtrada, la de otro parque con el mismo nombre
            # quedaría como única candidata.
            assets = self.cached.assets if self.cached is not None else []
            match = detect_turbine(self.wtg.path, self.name_entry.get().strip(), assets)
            found = match.asset
            if found is not None and found.id not in {a.id for a in self.offered}:
                self._detected = None  # cerrada o ya en la jornada: no se propone ninguna
                text = (DETECTED_CLOSED if found.closed else DETECTED_IN_WORKDAY).format(machine=_machine_name(found))
                self.detected_label.configure(text=text, foreground=TOKENS["caution"])
            else:
                self._detected = found.id if found is not None else None
                self.detected_label.configure(text=DETECTED.format(reason=match.reason) if self._detected else "",
                                              foreground=TOKENS["text_muted"])
            self._select(self._detected)
        self._update_continue()

    def _select(self, asset_id: str | None) -> None:
        current = self.machine_tree.selection()
        if asset_id is not None:
            self.machine_tree.selection_set(asset_id)
            self.machine_tree.see(asset_id)
        elif current:
            self.machine_tree.selection_remove(*current)
        self._machine_changed()

    def _selected_asset(self) -> Asset | None:
        sel = self.machine_tree.selection()
        return next((a for a in self.offered if sel and a.id == sel[0]), None)

    def _machine_selected(self) -> None:
        asset = self._selected_asset()
        if (asset.id if asset is not None else None) != self._detected:
            self._manual = True
        self._machine_changed()

    def _machine_changed(self) -> None:
        """Otra máquina elegida: hay que confirmarla de nuevo."""
        asset = self._selected_asset()
        if asset is None or asset.id != self._confirmed:
            self._confirmed = None
            self._set_confirmed(False)
        self.confirm_check.state(["!disabled"] if asset is not None else ["disabled"])
        self._update_continue()

    def _set_confirmed(self, on: bool) -> None:
        self.setvar(str(self.confirm_check.cget("variable")), "1" if on else "0")

    def _confirm_toggled(self) -> None:
        asset = self._selected_asset()
        on = asset is not None and self.confirm_check.instate(["selected"])
        self._confirmed = asset.id if on else None
        if not on:
            self._set_confirmed(False)
        self._update_continue()

    def _missing(self) -> list[str]:
        asset = self._selected_asset()
        if self.wtg is None or asset is None:
            return []
        return missing_sections(self.wtg, asset.required_blades)

    # --- estado ---

    def _set_status(self, text: str, error: bool = False) -> None:
        self.status_label.configure(text=text,
                                    foreground=TOKENS["critical"] if error else TOKENS["text_muted"])

    def _has_sections(self) -> bool:
        return self.wtg is not None and any(f for faces in self.wtg.blades.values() for f in faces.values())

    def update_continue(self) -> None:
        self._update_continue()

    def _ready(self) -> Asset | None:
        """La máquina confirmada si se puede continuar (carpeta con secciones, longitud válida,
        máquina confirmada y completa); si no, None."""
        asset = self._selected_asset()
        if (asset is None or asset.id != self._confirmed or not self.confirm_check.instate(["selected"])
                or not self._has_sections() or parse_blade_length(self.length_entry.get()) is None
                or self._missing()):
            return None
        return asset

    def _update_continue(self) -> None:
        text = self.length_entry.get()
        self.length_error.configure(text=length_error(text))
        missing = self._missing()
        self.missing_label.configure(text=missing_text(missing) if missing else "")
        self.continue_button.state(["!disabled"] if self._ready() is not None else ["disabled"])

    # --- acciones ---

    def _continue(self) -> None:
        from nexus_desktop.ui.screens.marking import MarkingScreen

        asset = self._ready()
        if asset is None or self.cached is None:
            self._update_continue()
            return
        state = self.app.state
        if state.wtg is not self.wtg or state.marks is None:  # carpeta nueva: marcas nuevas
            state.wtg = self.wtg
            state.marks = MarkingState(self.wtg.blades)
            state.strips, state.sections = {}, []
        state.project, state.asset = self.cached.project, asset
        state.turbine_name = asset.name
        state.blade_length_m = parse_blade_length(self.length_entry.get())
        self.app.show(MarkingScreen)

    def _back(self) -> None:
        from nexus_desktop.ui.screens.start import StartScreen

        self.app.show(StartScreen)


def _machine_name(asset: Asset) -> str:
    """«WTG-01 (Parque Norte)», o solo el nombre si no tiene parque."""
    return f"{asset.name} ({asset.site_name})" if asset.site_name else asset.name
