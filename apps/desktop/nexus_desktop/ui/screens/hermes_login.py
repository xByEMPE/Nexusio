"""Paso 1 del módulo Hermes: iniciar sesión en Hermes (SSO) con el correo y la contraseña que
asigna Hermes. El token vive solo en memoria; la contraseña nunca se guarda; con «Recordar correo»
solo se guarda el correo (`hermes/prefs.py`)."""
from __future__ import annotations

import logging
from tkinter import ttk

from nexus_desktop.hermes import prefs
from nexus_desktop.hermes.client import HermesApiError
from nexus_desktop.ui.screens.base import Screen
from nexus_desktop.ui.theme import TOKENS
from nexus_desktop.ui.widgets import card, field

EMPTY_FIELDS = "Escribe tu correo y tu contraseña de Hermes."
GENERIC_ERROR = "No se pudo iniciar sesión en Hermes por un error inesperado. Revisa el registro."
SIGNING_IN = "Iniciando sesión en Hermes…"
log = logging.getLogger(__name__)


class HermesLoginScreen(Screen):
    def __init__(self, master, app) -> None:
        super().__init__(master, app)
        self._busy = False
        panel = card(self, 28)
        panel.place(relx=0.5, rely=0.42, anchor="center")
        ttk.Label(panel, text="Iniciar sesión en Hermes", style="Title.TLabel",
                  background=TOKENS["surface"]).grid(row=0, column=0, sticky="w")
        ttk.Label(panel, text="Usa el correo y la contraseña que te asignó Hermes (SGRE).",
                  style="Panel.Muted.TLabel", wraplength=320, justify="left").grid(
            row=1, column=0, sticky="w", pady=(2, 18))
        self.email_entry = field(panel, 2, "Correo de Hermes")
        self.password_entry = field(panel, 4, "Contraseña de Hermes", show="*")
        self.remember_check = ttk.Checkbutton(panel, text="Recordar correo (la contraseña nunca se guarda)")
        self.remember_check.state(["!alternate"])
        self.remember_check.grid(row=6, column=0, sticky="w", pady=(0, 10))
        self.status_label = ttk.Label(panel, text="", style="Panel.TLabel", foreground=TOKENS["critical"],
                                      wraplength=320, justify="left")
        self.status_label.grid(row=7, column=0, sticky="w", pady=(0, 10))
        self.submit_button = ttk.Button(panel, text="Iniciar sesión", style="Accent.TButton", command=self.submit)
        self.submit_button.grid(row=8, column=0, sticky="ew")
        self.back_button = ttk.Button(panel, text="Volver al inicio", command=self._back)
        self.back_button.grid(row=9, column=0, sticky="ew", pady=(8, 0))
        for widget in (self.email_entry, self.password_entry):
            widget.bind("<Return>", lambda _e: self.submit())
        remembered = prefs.load_email()
        if remembered:
            self.email_entry.insert(0, remembered)
            self.remember_check.state(["selected"])

    def on_show(self) -> None:
        if not self.app.advanced.unlocked:  # no se llega aquí sin pasar por la verificación de acceso
            self.app.show_advanced_gate()
            return
        if self.app.hermes.logged_in:
            self.app.show_hermes_upload()
            return
        (self.password_entry if self.email_entry.get() else self.email_entry).focus_set()

    def _back(self) -> None:
        from nexus_desktop.ui.screens.start import StartScreen

        self.app.show(StartScreen)

    def submit(self) -> None:
        if self._busy:
            return
        email, password = self.email_entry.get().strip(), self.password_entry.get()
        if not email or not password:
            self.status_label.configure(text=EMPTY_FIELDS, foreground=TOKENS["critical"])
            return
        self.password_entry.delete(0, "end")
        self._set_busy(True)
        client = self.app.hermes
        client.set_log(self.app.hermes_log().add)
        remember = self.remember_check.instate(["selected"])
        self.run_async(lambda: client.login(email, password), lambda _r: self._logged_in(email, remember),
                       self._failed)

    def _set_busy(self, busy: bool) -> None:
        self._busy = busy
        flag = ["disabled"] if busy else ["!disabled"]
        for widget in (self.email_entry, self.password_entry, self.submit_button, self.back_button,
                       self.remember_check):
            widget.state(flag)
        self.status_label.configure(text=SIGNING_IN if busy else "",
                                    foreground=TOKENS["text_muted"] if busy else TOKENS["critical"])

    def _logged_in(self, email: str, remember: bool) -> None:
        try:
            prefs.save_email(email if remember else "")
        except OSError:
            log.warning("No se pudo guardar el correo recordado de Hermes")
        self.app.show_hermes_upload()

    def _failed(self, exc: Exception) -> None:
        self._set_busy(False)
        if isinstance(exc, HermesApiError):
            text = str(exc)
        else:
            self.app.hermes_log().add("error", "Error inesperado al iniciar sesión en Hermes.", exc)
            text = GENERIC_ERROR
        path = self.app.hermes_log().path
        if path:
            text += f"\nDetalles completos: {path}"
        self.status_label.configure(text=text, foreground=TOKENS["critical"])
        self.password_entry.focus_set()
