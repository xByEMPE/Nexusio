"""Paso 2 del módulo Hermes: launcher de subida (carpeta WTG, ID de inspección, turbina, vista
previa de telemetría, subida con progreso, cancelación, reintento de lo fallido y registro).

Decisiones:
- El ID de inspección no tiene valor por defecto (obligatorio, entero positivo).
- La distancia al aguijón no válida (ausente, 0 o mayor a 7 m; un valor real > 0 y <= 7 se respeta) bloquea la secuencia en la vista previa; se puede
  corregir a mano o, de forma explícita (casilla desmarcada por defecto), sustituir por 4.5 m, y
  la sustitución queda en el registro con el valor original.
- El método (Standard / Single Stop) lo elige el técnico en el selector; se preselecciona solo si ya está
  guardado para la carpeta (`plan.stored_method`). Sin método elegido no hay vista previa ni subida.
- Single Stop: sus distancias reales
  valen hasta 30 m, se envían tal cual y nunca se reescriben en el Excel; no hay sustitución, solo la
  corrección manual. Sin Excel se escribe el Excel Single Stop (nunca el de Standard).
- La turbina solo se marca «complete» si TODO subió bien (ver hermes/uploader.py).
"""
from __future__ import annotations

import threading
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk

from nexus_desktop.config import resolve_exiftool
from nexus_desktop.domain.wtg_folder import scan_wtg
from nexus_desktop.hermes import plan as planmod
from nexus_desktop.hermes.excel import ExcelWriteError, excel_name, update_workbook
from nexus_desktop.hermes import prefs
from nexus_desktop.hermes.client import HermesApiError
from nexus_desktop.hermes.telemetry import DEFAULT_DISTANCE_M
from nexus_desktop.hermes.uploader import HermesUploader, UploadReport, UploadState
from nexus_desktop.singlestop.excel_source import SourceError
from nexus_desktop.singlestop.model import METHOD_SINGLE_STOP, METHOD_STANDARD
from nexus_desktop.ui.screens.base import Screen
from nexus_desktop.ui.theme import TOKENS, font
from nexus_desktop.ui.widgets import LogPanel

EXIFTOOL_MISSING = ("No se encontró exiftool, necesario para leer la telemetría de las fotos. Revisa "
                    "NEXUS_EXIFTOOL o reinstala la app.")
NO_PLAN = "Primero elige la carpeta y pulsa «Vista previa»."
CHOOSE_METHOD = "Elige el método de la inspección (Standard o Single Stop) antes de la vista previa."
POLL_MS = 150
MIN_HEIGHT = 840
COLUMNS = (("seq", "Secuencia", 110), ("n", "Imágenes", 70), ("lat", "Lat", 90), ("lon", "Lon", 90),
           ("alt", "Alt", 70), ("pitch", "Pitch", 60), ("roll", "Roll", 60), ("yaw", "Yaw", 60),
           ("dist", "Distancia (m)", 100), ("status", "Estado", 260))


def _fmt(value, digits: int = 5) -> str:
    return "—" if value is None else f"{value:.{digits}f}".rstrip("0").rstrip(".")


class HermesUploadScreen(Screen):
    def __init__(self, master, app) -> None:
        super().__init__(master, app)
        self.running = False
        self.wtg = None
        self.plan: planmod.UploadPlan | None = None
        self.state = UploadState()
        self._cancel = threading.Event()
        self._progress = (0, 0, "")
        self._poll_id: str | None = None
        self._rows: dict[str, tuple[str, str]] = {}
        self._suggested = ""
        self.last_report: UploadReport | None = None
        # Única variable Tk de la pantalla (la piden los botones de opción, como en Importar): se suelta en
        # on_hide, en el hilo de Tk. Vacía = sin método elegido.
        self.method_var: tk.StringVar | None = tk.StringVar(master=self, value="")

        head = ttk.Frame(self)
        head.pack(fill="x")
        ttk.Label(head, text="Subir a Hermes", style="Title.TLabel").pack(side="left")
        self.logout_button = ttk.Button(head, text="Cerrar sesión de Hermes", command=self._logout)
        self.logout_button.pack(side="right")
        self.back_button = ttk.Button(head, text="Volver al inicio", command=self._home)
        self.back_button.pack(side="right", padx=(0, 8))
        ttk.Label(head, text=f"Sesión de Hermes: {app.hermes.email or ''}", style="Muted.TLabel").pack(
            side="right", padx=(0, 12))

        self.pane = ttk.PanedWindow(self, orient="vertical")
        top = ttk.Frame(self.pane)
        self.pane.add(top, weight=3)
        self.log_panel = LogPanel(self.pane, app.hermes_log())
        self.pane.add(self.log_panel, weight=2)

        form = ttk.Frame(self, style="Panel.TFrame", padding=12)
        form.pack(fill="x", pady=(10, 0))
        form.columnconfigure(1, weight=1)
        ttk.Label(form, text="Carpeta del WTG", style="Panel.TLabel").grid(row=0, column=0, sticky="w")
        self.folder_label = ttk.Label(form, text="(ninguna)", style="Panel.Muted.TLabel")
        self.folder_label.grid(row=0, column=1, sticky="w", padx=8)
        self.folder_button = ttk.Button(form, text="Elegir carpeta…", command=self._browse)
        self.folder_button.grid(row=0, column=2, sticky="e")
        ids = ttk.Frame(form, style="Panel.TFrame", borderwidth=0)
        ids.grid(row=1, column=0, columnspan=2, sticky="w", pady=(8, 0))
        ttk.Label(ids, text="ID de inspección (SGRE)", style="Panel.TLabel").pack(side="left")
        self.id_entry = ttk.Entry(ids, width=12)
        self.id_entry.pack(side="left", padx=(8, 24))
        ttk.Label(ids, text="Nombre de turbina", style="Panel.TLabel").pack(side="left")
        self.turbine_entry = ttk.Entry(ids, width=22)
        self.turbine_entry.pack(side="left", padx=(8, 0))
        self.preview_button = ttk.Button(form, text="Vista previa", style="Accent.TButton", command=self.preview)
        self.preview_button.grid(row=1, column=2, sticky="e", pady=(8, 0))
        self.form_status = ttk.Label(form, text="", style="Panel.Muted.TLabel", wraplength=700, justify="left")
        self.form_status.grid(row=2, column=0, columnspan=3, sticky="w", pady=(8, 0))
        method_row = ttk.Frame(form, style="Panel.TFrame", borderwidth=0, relief="flat")
        method_row.grid(row=3, column=0, columnspan=3, sticky="ew", pady=(8, 0))
        ttk.Label(method_row, text="Método:", style="Panel.TLabel").pack(side="left")
        self.standard_radio = ttk.Radiobutton(method_row, text="Standard", value=METHOD_STANDARD,
                                              variable=self.method_var, command=self._method_changed)
        self.standard_radio.pack(side="left", padx=(12, 0))
        self.single_stop_radio = ttk.Radiobutton(method_row, text="Single Stop", value=METHOD_SINGLE_STOP,
                                                 variable=self.method_var, command=self._method_changed)
        self.single_stop_radio.pack(side="left", padx=(12, 0))
        self.method_label = ttk.Label(method_row, text="", style="Panel.Muted.TLabel")
        self.method_label.pack(side="left", padx=(12, 0))
        for entry in (self.id_entry, self.turbine_entry):
            entry.bind("<Return>", lambda _e: self.preview())

        mid = ttk.Frame(top)
        mid.pack(fill="both", expand=True, pady=(8, 0))
        self.tree = ttk.Treeview(mid, columns=[c[0] for c in COLUMNS], show="headings", selectmode="browse", height=5)
        for key, title, width in COLUMNS:
            self.tree.heading(key, text=title)
            self.tree.column(key, width=width, anchor="w", stretch=key == "status")
        self.tree.tag_configure("blocked", foreground=TOKENS["critical"])
        self.tree.tag_configure("warn", foreground=TOKENS["caution"])
        sb = ttk.Scrollbar(mid, orient="vertical", command=self.tree.yview)
        self.tree.configure(yscrollcommand=sb.set)
        self.tree.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")
        self.tree.bind("<<TreeviewSelect>>", lambda _e: self._select())

        fix = ttk.Frame(self, style="Panel.TFrame", padding=10)
        self.fix_frame = fix  # solo se muestra al elegir una secuencia con avisos
        fix.columnconfigure(1, weight=1)
        self.detail_label = ttk.Label(fix, text="Selecciona una secuencia para ver sus avisos.",
                                      style="Panel.Muted.TLabel", wraplength=700, justify="left")
        self.detail_label.grid(row=0, column=0, columnspan=4, sticky="w")
        ttk.Label(fix, text="Distancia manual (m)", style="Panel.TLabel").grid(row=1, column=0, sticky="w", pady=(6, 0))
        self.distance_entry = ttk.Entry(fix, width=8)
        self.distance_entry.grid(row=1, column=1, sticky="w", padx=8, pady=(6, 0))
        self.apply_button = ttk.Button(fix, text="Aplicar", command=self.apply_distance)
        self.apply_button.grid(row=1, column=2, sticky="w", pady=(6, 0))
        self.substitute_check = ttk.Checkbutton(
            fix, text=f"Sustituir por {DEFAULT_DISTANCE_M:g} m (se registra el valor original)",
            command=self.toggle_substitute)
        self.substitute_check.state(["!alternate"])
        self.substitute_check.grid(row=1, column=3, sticky="w", padx=(12, 0), pady=(6, 0))
        self.distance_entry.bind("<Return>", lambda _e: self.apply_distance())

        act = ttk.Frame(self)
        act.pack(fill="x", pady=(8, 0))
        self.act_frame = act
        self.complete_check = ttk.Checkbutton(act, text="Marcar la turbina como completada si todo sube bien")
        self.complete_check.state(["!alternate", "selected"])
        self.complete_check.pack(side="left")
        self.cancel_button = ttk.Button(act, text="Cancelar", command=self.cancel)
        self.cancel_button.pack(side="right")
        self.upload_button = ttk.Button(act, text="Subir a Hermes", style="Accent.TButton", command=self.start_upload)
        self.upload_button.pack(side="right", padx=(0, 8))
        self.restart_button = ttk.Button(act, text="Volver a subir todo…", command=self.restart_all)
        self.complete_now_button = ttk.Button(act, text="Completar turbina…", command=self.complete_anyway)
        bar = ttk.Frame(self)
        bar.pack(fill="x", pady=(6, 0))
        self.progress_bar = ttk.Progressbar(bar, mode="determinate", maximum=1)
        self.progress_bar.pack(side="left", fill="x", expand=True)
        self.progress_label = ttk.Label(bar, text="", style="Muted.TLabel")
        self.progress_label.pack(side="left", padx=(8, 0))
        self.summary_label = ttk.Label(self, text="", wraplength=800, justify="left")
        # El panel dividido (tabla de secuencias + registro) ocupa lo que sobra; lo demás no se recorta.
        self.pane.pack(fill="both", expand=True, pady=(8, 0))
        self._set_enabled()
        self._set_substitute_enabled(False)

    def _set_summary(self, text: str, color: str | None = None) -> None:
        self.summary_label.configure(text=text, foreground=color or TOKENS["text"])
        if text:
            self.summary_label.pack(fill="x", pady=(6, 0), before=self.pane)
        else:
            self.summary_label.pack_forget()

    # --- ciclo de vida ---

    def on_show(self) -> None:
        if not self.app.advanced.unlocked or not self.app.hermes.logged_in:
            self.app.show_hermes_login() if self.app.advanced.unlocked else self.app.show_advanced_gate()
            return
        if self.app.winfo_height() < MIN_HEIGHT:  # la pantalla necesita sitio para la tabla y el registro
            self.app.geometry(f"{max(self.app.winfo_width(), 1000)}x{MIN_HEIGHT}")
        self.after(60, self._place_sash)
        if self.app.state.wtg is not None:
            self._load_folder(self.app.state.wtg.path)
        self.id_entry.focus_set()

    def _place_sash(self) -> None:
        """La tabla de secuencias y el registro se reparten el sitio: la tabla no debe quedar en cero."""
        try:
            total = self.pane.winfo_height()
            if total > 200:
                self.pane.sashpos(0, int(total * 0.42))
        except Exception:
            pass

    def on_hide(self) -> None:
        if self._poll_id is not None:
            try:
                self.after_cancel(self._poll_id)
            except Exception:
                pass
            self._poll_id = None
        self._held_method = self.method
        self.method_var = None  # la variable Tk se libera aquí, en el hilo de Tk

    # --- método ---

    @property
    def method(self) -> str | None:
        """Método elegido en el selector; None si el técnico aún no eligió."""
        if self.method_var is None:
            return getattr(self, "_held_method", None)
        return self.method_var.get() or None

    def _method_changed(self) -> None:
        """Cambio a mano: vale para la próxima vista previa; la ya calculada con el otro método se descarta.
        No escribe nada en el Excel."""
        self.method_label.configure(text="(elegido a mano)")
        if self.plan is not None and self.plan.method != self.method:
            self.plan = None
            self.state = UploadState()
            self._fill_tree()
            self._status("Cambió el método: pulsa «Vista previa».")
        self._set_enabled()

    def _home(self) -> None:
        from nexus_desktop.ui.screens.start import StartScreen

        if not self.running:
            self.app.show(StartScreen)

    def _logout(self) -> None:
        if self.running:
            return
        self.app.hermes.logout()
        self.app.show_hermes_login()

    # --- carpeta y vista previa ---

    def _browse(self) -> None:
        path = filedialog.askdirectory(parent=self, title="Elige la carpeta del WTG", mustexist=True)
        if path:
            self._load_folder(Path(path))

    def _load_folder(self, path: Path) -> None:
        self.folder_label.configure(text=str(path))
        self.method_label.configure(text="")
        self._status("Leyendo la carpeta…")
        state = self.app.state
        # Si la carpeta es la que acaba de procesar la app, su método manda sobre la detección.
        app_method = state.method if state.wtg is not None and Path(state.wtg.path) == Path(path) else None

        def work():
            wtg = scan_wtg(path)
            stored = planmod.stored_method(path, app_method)
            hint = None if stored else planmod.method_hint(path, exiftool=resolve_exiftool())
            return wtg, stored, hint

        self.run_async(work, lambda r: self._folder_read(*r), lambda e: self._status(
            f"No se pudo leer la carpeta: {e}", error=True))

    def _folder_read(self, wtg, stored: tuple[str, str] | None = None, hint: str | None = None) -> None:
        """Preselecciona el método guardado para la carpeta; si no hay, nada elegido (con la pista
        geométrica si la hay): el técnico elige."""
        self.wtg = wtg
        if self.method_var is not None:
            self.method_var.set(stored[0] if stored else "")
        if stored:
            self.method_label.configure(text=f"({stored[1]})")
        else:
            text = "Elige el método de esta inspección antes de la vista previa."
            if hint:
                text += f" (parece {planmod.METHOD_NAMES[hint]})"
            self.method_label.configure(text=text)
        self.plan = None
        self.state = UploadState()
        self._fill_tree()
        current = self.turbine_entry.get().strip()
        if not current or current == self._suggested:
            self._suggested = planmod.suggest_turbine_name(wtg.path.name)
            self.turbine_entry.delete(0, "end")
            self.turbine_entry.insert(0, self._suggested)
        found = sum(len(f) for f in wtg.blades.values())
        text = f"{found} de 12 secuencias con fotos."
        if wtg.missing:
            text += " Sin fotos: " + ", ".join(wtg.missing) + "."
        if not found:
            text = "La carpeta no tiene la estructura esperada (palas A/B/C con LE, TE, PS, SS)."
        self._status(text, error=not found)
        self._set_enabled()

    def _status(self, text: str, error: bool = False) -> None:
        self.form_status.configure(text=text, foreground=TOKENS["critical"] if error else TOKENS["text_muted"])

    def _inputs(self) -> tuple[int, str] | None:
        try:
            return planmod.parse_inspection_id(self.id_entry.get()), planmod.validate_turbine_name(self.turbine_entry.get())
        except ValueError as exc:
            self._status(str(exc), error=True)
            return None

    def preview(self) -> None:
        if self.running or self.wtg is None:
            if self.wtg is None:
                self._status(NO_PLAN, error=True)
            return
        if self.method is None:
            self._status(CHOOSE_METHOD, error=True)
            return
        inputs = self._inputs()
        if inputs is None:
            return
        exiftool = resolve_exiftool()
        if exiftool is None:
            self._status(EXIFTOOL_MISSING, error=True)
            return
        inspection, turbine = inputs
        wtg, method = self.wtg, self.method
        self._status("Leyendo la telemetría de las primeras fotos…")
        self.preview_button.state(["disabled"])

        def done(result) -> None:
            seqs, omitted, notes = result
            if self.method != method:  # el técnico cambió el método mientras se calculaba: se descarta
                self._status("Cambió el método: pulsa «Vista previa».")
                self._set_enabled()
                return
            log = self.app.hermes_log()
            for level, text in notes:
                log.add(level, text)
            try:
                prefs.save_inspection_id(wtg.path, inspection)  # el Importador lo usará en el Excel
            except OSError:
                pass
            self.plan = planmod.UploadPlan(inspection, turbine, seqs, omitted, method=method)
            self.state = UploadState()
            self._fill_tree()
            blocked = sum(1 for s in seqs if s.blocked)
            msg = f"{len(seqs)} secuencia(s), {self.plan.total_images} imagen(es)."
            if blocked and method == METHOD_SINGLE_STOP:
                msg += f" {blocked} bloqueada(s): mira su motivo; si no se corrigen, se omitirán."
            elif blocked:
                msg += f" {blocked} bloqueada(s): corrige su distancia o se omitirán."
            if ("warning", planmod.LOOKS_SUBSTITUTED) in notes:
                msg += " " + planmod.LOOKS_SUBSTITUTED
            self._status(msg, error=bool(blocked) or ("warning", planmod.LOOKS_SUBSTITUTED) in notes)
            self._set_enabled()

        def failed(exc: Exception) -> None:
            if isinstance(exc, ExcelWriteError):  # p. ej. el Excel está abierto en Excel
                self.app.hermes_log().add("error", str(exc))
                self._status(str(exc), error=True)
                self._set_enabled()
                if messagebox.askretrycancel("Excel no actualizado", str(exc) + "\n\n¿Reintentar?", parent=self):
                    self.preview()
                return
            if isinstance(exc, SourceError):  # Single Stop: la inspección no se pudo leer (no se escribe nada)
                self.app.hermes_log().add("error", str(exc))
                self._status(str(exc), error=True)
                self._set_enabled()
                return
            self.app.hermes_log().add("error", "No se pudo leer el EXIF para la vista previa.", exc)
            self._status(f"No se pudo leer la telemetría: {exc}", error=True)
            self._set_enabled()

        if method == METHOD_SINGLE_STOP:
            self.run_async(lambda: planmod.build_sequences_single_stop(wtg, exiftool, turbine, inspection),
                           done, failed)
            return
        self.run_async(lambda: planmod.build_sequences_with_excel(wtg, exiftool, turbine, inspection), done, failed)

    def _fill_tree(self) -> None:
        self.tree.delete(*self.tree.get_children())
        self._rows = {}
        if not self.tree.selection():
            self.fix_frame.pack_forget()
        if self.plan is None:
            return
        for seq in self.plan.sequences:
            t = seq.telemetry
            dist, src = seq.effective_distance()
            reason = seq.block_reason()
            tag = "blocked" if reason else ("warn" if t.warnings else "")
            status = "BLOQUEADA: " + reason if reason else ("Lista" + (f" (distancia {src})" if src != "exif" else ""))
            if seq.substituted_count:
                status += f" · ATENCIÓN: {seq.substituted_count} distancia(s) sustituida(s), no medidas"
                tag = tag or "warn"
            raw = _fmt(t.distance_raw, 3)
            dtext = _fmt(dist, 3) if dist is not None and src != "exif" else raw
            if src != "exif" and dist is not None:
                dtext = f"{_fmt(dist, 3)} (EXIF {raw})"
            iid = self.tree.insert("", "end", values=(seq.label, len(seq.images), _fmt(t.lat), _fmt(t.lon),
                                                      _fmt(t.alt, 2), _fmt(t.pitch, 1), _fmt(t.roll, 1),
                                                      _fmt(t.yaw, 1), dtext, status), tags=(tag,) if tag else ())
            self._rows[iid] = seq.key

    def _selected(self):
        sel = self.tree.selection()
        if not sel or self.plan is None:
            return None
        return self.plan.get(self._rows[sel[0]])

    def _select(self) -> None:
        seq = self._selected()
        if seq is None:
            return
        t = seq.telemetry
        lines = list(t.errors) + list(t.warnings)
        if seq.substituted_count:
            lines.append(f"{seq.substituted_count} de {len(seq.images)} distancias de esta secuencia fueron "
                         "sustituidas por valores aleatorios de [4, 5] m (el láser no midió): NO son mediciones reales.")
        if lines or seq.needs_distance:
            self.fix_frame.pack(fill="x", pady=(8, 0), before=self.act_frame)
        else:
            self.fix_frame.pack_forget()
        self.detail_label.configure(text=f"{seq.label}: " + (" ".join(lines) if lines else "sin avisos."))
        needs = seq.needs_distance
        self._set_substitute_enabled(needs and not self.running)
        self.distance_entry.delete(0, "end")
        if seq.distance_override is not None:
            self.distance_entry.insert(0, f"{seq.distance_override:g}")
        self.substitute_check.state(["selected" if seq.substitute_default else "!selected"])
        if seq.single_stop:  # Single Stop nunca sustituye: solo la corrección manual
            self.substitute_check.state(["disabled", "!selected"])

    def _set_substitute_enabled(self, on: bool) -> None:
        flag = ["!disabled"] if on else ["disabled"]
        for w in (self.distance_entry, self.apply_button, self.substitute_check):
            w.state(flag)

    def apply_distance(self) -> None:
        seq = self._selected()
        if seq is None:
            return
        text = self.distance_entry.get().strip()
        if not text:
            seq.distance_override = None
        else:
            try:
                seq.distance_override = planmod.parse_distance(text, seq.distance_max)
            except ValueError as exc:
                self._status(str(exc), error=True)
                return
        self._refresh_keep_selection()

    def toggle_substitute(self) -> None:
        seq = self._selected()
        if seq is None:
            return
        seq.substitute_default = self.substitute_check.instate(["selected"])
        self._refresh_keep_selection()

    def _refresh_keep_selection(self) -> None:
        sel = self.tree.selection()
        key = self._rows.get(sel[0]) if sel else None
        self._fill_tree()
        for iid, k in self._rows.items():
            if k == key:
                self.tree.selection_set(iid)
        self._set_enabled()

    # --- subida ---

    def _set_enabled(self) -> None:
        idle = not self.running
        chosen = self.method is not None
        ready = (idle and chosen and self.plan is not None and self.plan.method == self.method
                 and any(not s.blocked for s in self.plan.sequences))
        self.upload_button.state(["!disabled"] if ready else ["disabled"])
        self.preview_button.state(["!disabled"] if idle and chosen and self.wtg is not None else ["disabled"])
        for w in (self.standard_radio, self.single_stop_radio):
            w.state(["!disabled"] if idle else ["disabled"])
        self.folder_button.state(["!disabled"] if idle else ["disabled"])
        self.cancel_button.state(["!disabled"] if self.running else ["disabled"])
        for w in (self.back_button, self.logout_button):
            w.state(["!disabled"] if idle else ["disabled"])
        text = "Reintentar lo fallido" if idle and self.state.has_failures() else "Subir a Hermes"
        self.upload_button.configure(text=text)
        if idle and self.state.sent_keys():
            self.restart_button.pack(side="right", padx=(0, 8))
        else:
            self.restart_button.pack_forget()

    def start_upload(self, restart=None) -> None:
        if self.running:
            return
        if self.plan is None:
            self._status(NO_PLAN, error=True)
            return
        inputs = self._inputs()
        if inputs is None:
            return
        inspection, turbine = inputs
        if (inspection, turbine) != (self.plan.inspection_id, self.plan.turbine):
            # El Excel y la telemetría se generaron con otro ID/turbina: hay que repetir la vista previa.
            self._status("Cambió el ID de inspección o la turbina: pulsa «Vista previa» antes de subir.", error=True)
            return
        blocked = [s for s in self.plan.sequences if s.blocked]
        todo = sum(1 for s in self.plan.sequences if not s.blocked)
        text = (f"Se subirán las secuencias a la inspección {inspection}, turbina «{turbine}». Si una secuencia "
                "ya existe en Hermes, se reemplaza.")
        if blocked or self.plan.omitted:
            text += f"\n{len(blocked)} bloqueada(s) y {len(self.plan.omitted)} sin fotos se omitirán y la turbina NO se completará."
        if not messagebox.askokcancel("Subir a Hermes", text + f"\n\n¿Continuar con {todo} secuencia(s)?", parent=self):
            return
        self._run(restart)

    def restart_all(self) -> None:
        if self.running or self.plan is None:
            return
        if not messagebox.askyesno("Volver a subir todo", "Hermes sobrescribe las secuencias ya enviadas: se borran "
                                   "sus imágenes previas y se vuelven a subir. ¿Volver a subir todo?", parent=self):
            return
        self._run(list(self.state.sequences.keys()))

    def _run(self, restart) -> None:
        self._cancel = threading.Event()
        client = self.app.hermes
        log = self.app.hermes_log()
        client.set_log(log.add)
        client.cancel = self._cancel
        up = HermesUploader(client, self.plan, self.state, log=log.add, cancel=self._cancel,
                            progress=lambda d, t, x: setattr(self, "_progress", (d, t, x)))
        auto = self.complete_check.instate(["selected"])
        self.running = True
        self._progress = (0, 0, "")
        self._set_summary("")
        self._uploader = up
        self._set_enabled()
        self._poll()
        plan, folder = self.plan, self.wtg.path

        def work():
            self._sync_excel(plan, folder)
            return up.run(restart=restart, complete_when_ok=auto)

        self.run_async(work, self._finished, self._crashed)

    def _sync_excel(self, plan, folder) -> None:
        """Antes de subir: las distancias corregidas a mano (o sustituidas por 4.5 m) también quedan en el
        Excel, para que coincida con lo que se envía. Hilo de trabajo."""
        fixes = {s.key: s.fix_value() for s in plan.sequences if s.needs_distance and s.fix_value() is not None}
        target = folder / excel_name(plan.turbine)
        if fixes and not target.is_file():
            self.app.hermes_log().add("warning", "No hay Excel en la carpeta: las distancias corregidas se envían "
                                                 "a Hermes pero no quedan registradas en un Excel.")
        elif fixes and plan.method == METHOD_SINGLE_STOP:  # las distancias reales (hasta 30 m) no se tocan
            update_workbook(target, distance_fixes=fixes, valid_max_m=planmod.distance_max(METHOD_SINGLE_STOP))
            self.app.hermes_log().add("info", f"Excel actualizado con las distancias corregidas de {len(fixes)} secuencia(s).")
        elif fixes:
            update_workbook(target, distance_fixes=fixes)
            self.app.hermes_log().add("info", f"Excel actualizado con las distancias corregidas de {len(fixes)} secuencia(s).")

    def _poll(self) -> None:
        d, t, text = self._progress
        self.progress_bar.configure(maximum=max(t, 1), value=d)
        self.progress_label.configure(text=f"{d}/{t}  {text}" if t else "")
        self._poll_id = self.after(POLL_MS, self._poll) if self.running else None

    def cancel(self) -> None:
        if self.running:
            self._cancel.set()
            self.cancel_button.state(["disabled"])
            self.cancel_button.configure(text="Cancelando…")

    def _finished(self, report: UploadReport) -> None:
        self.running = False
        self.cancel_button.configure(text="Cancelar")
        self.last_report = report
        log = self.app.hermes_log()
        for line in report.lines():
            log.add("error" if "FALLÓ" in line else "warning" if "OMITIDA" in line or "NO se" in line
                    else "success" if report.all_ok else "info", line)
        self._poll()
        shown = report.lines()
        extra = "" if len(shown) <= 8 else f"\n… {len(shown) - 8} línea(s) más en el registro."
        ok = report.all_ok and report.completed
        self._set_summary("\n".join(shown[:8]) + extra, TOKENS["telemetry"] if ok else TOKENS["caution"])
        if not report.all_ok and report.sequences_ok > 0 and not report.cancelled and not report.aborted:
            self.complete_now_button.pack(side="right", padx=(0, 8))
        else:
            self.complete_now_button.pack_forget()
        self._set_enabled()

    def _crashed(self, exc: Exception) -> None:
        self.running = False
        self.cancel_button.configure(text="Cancelar")
        if isinstance(exc, ExcelWriteError):
            self.app.hermes_log().add("error", str(exc))
            self._set_summary(str(exc) + " Pulsa «Subir a Hermes» para reintentar.", TOKENS["critical"])
            self._set_enabled()
            return
        self.app.hermes_log().add("error", "Error inesperado durante la subida a Hermes.", exc)
        self._set_summary("Error inesperado durante la subida; revisa el registro.", TOKENS["critical"])
        self._set_enabled()

    def missing_summary(self) -> str:
        """Qué falta para que la turbina esté completa (para la confirmación y el registro)."""
        plan, state = self.plan, self.state
        failed = sum(len(st.failed) for st in state.sequences.values())
        pending_imgs = seqs_missing = 0
        for seq in plan.sequences:
            st = state.sequences.get(seq.key)
            done = len(st.done) if st else 0
            if seq.blocked or not (st and st.meta_ok):
                seqs_missing += 1
                pending_imgs += len(seq.images)
            elif done < len(seq.images):
                seqs_missing += 1
                pending_imgs += len(seq.images) - done
        blocked = sum(1 for s in plan.sequences if s.blocked)
        return (f"{pending_imgs} imagen(es) sin subir en {seqs_missing} secuencia(s) de {len(plan.sequences)} "
                f"({failed} imagen(es) fallidas, {blocked} secuencia(s) bloqueadas) y "
                f"{len(plan.omitted)} lado(s) sin fotos")

    def complete_anyway(self) -> None:
        if self.running or self.plan is None:
            return
        missing = self.missing_summary()
        if not messagebox.askyesno("Completar turbina", "No todo subió bien. Falta: " + missing + ".\n\n"
                                   "Completar la turbina en Hermes con estos faltantes no se puede deshacer desde "
                                   "esta app. ¿Marcarla como completada de todos modos?", parent=self):
            return
        self._cancel = threading.Event()  # un Event cancelado de la corrida anterior bloquearía la llamada
        self.app.hermes.set_log(self.app.hermes_log().add)
        up = HermesUploader(self.app.hermes, self.plan, self.state, log=self.app.hermes_log().add,
                            cancel=self._cancel)

        def failed(exc: Exception) -> None:
            msg = str(exc) if isinstance(exc, HermesApiError) else "Error inesperado al completar."
            self._set_summary(msg, TOKENS["critical"])

        self.run_async(lambda: up.complete(note=missing), lambda _r: self._set_summary(
            "Turbina marcada como completada (con faltantes; quedó en el registro).", TOKENS["caution"]), failed)
