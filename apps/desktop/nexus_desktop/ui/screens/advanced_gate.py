"""Verificación de acceso a «Ajustes avanzados».

Compuerta disuasoria (ver nexus_desktop/advanced/gate.py): nada de lo tecleado se registra ni se
guarda; el mensaje de fallo es genérico y los intentos repetidos obligan a esperar.
"""
from __future__ import annotations

from tkinter import ttk

from nexus_desktop.ui.screens.base import Screen
from nexus_desktop.ui.theme import TOKENS
from nexus_desktop.ui.widgets import card, field

EMPTY_FIELDS = "Escribe tu usuario y tu contraseña."
CHECKING = "Verificando…"


class AdvancedGateScreen(Screen):
    def __init__(self, master, app) -> None:
        super().__init__(master, app)
        self._tick_id: str | None = None
        self._wait_left = 0
        self._busy = False
        panel = card(self, 28)
        panel.place(relx=0.5, rely=0.42, anchor="center")
        ttk.Label(panel, text="Ajustes avanzados", style="Title.TLabel",
                  background=TOKENS["surface"]).grid(row=0, column=0, sticky="w")
        ttk.Label(panel, text="Verifica tu acceso para continuar.", style="Panel.Muted.TLabel").grid(
            row=1, column=0, sticky="w", pady=(2, 18))
        self.user_entry = field(panel, 2, "Usuario (correo)")
        self.password_entry = field(panel, 4, "Contraseña", show="*")
        self.error_label = ttk.Label(panel, text="", style="Panel.TLabel", foreground=TOKENS["critical"],
                                     wraplength=300, justify="left")
        self.error_label.grid(row=6, column=0, sticky="w", pady=(0, 10))
        self.submit_button = ttk.Button(panel, text="Verificar acceso", style="Accent.TButton", command=self.submit)
        self.submit_button.grid(row=7, column=0, sticky="ew")
        self.back_button = ttk.Button(panel, text="Volver al inicio", command=self._back)
        self.back_button.grid(row=8, column=0, sticky="ew", pady=(8, 0))
        for widget in (self.user_entry, self.password_entry):
            widget.bind("<Return>", lambda _e: self.submit())
            widget.bind("<Escape>", self._escape)

    def on_show(self) -> None:
        wait = self.app.advanced.gate.limiter.remaining()  # la espera sigue aunque se salga y se vuelva
        if wait:
            self._start_wait(wait, f"Demasiados intentos. Espera {wait} s.")
        self.user_entry.focus_set()

    def on_hide(self) -> None:
        self._cancel_tick()

    def _escape(self, _event=None) -> None:
        if not self._busy:
            self._back()

    def _back(self) -> None:
        from nexus_desktop.ui.screens.start import StartScreen

        self.app.show(StartScreen)

    # --- verificación ---

    def submit(self) -> None:
        if self._busy or self._wait_left:
            return
        email, password = self.user_entry.get(), self.password_entry.get()
        if not email.strip() or not password:
            self.error_label.configure(text=EMPTY_FIELDS)
            return
        self.password_entry.delete(0, "end")  # no queda en el widget
        self._set_busy(True)
        gate = self.app.advanced.gate
        self.run_async(lambda: gate.check(email, password), self._checked, self._failed)

    def _set_busy(self, busy: bool) -> None:
        self._busy = busy
        flag = ["disabled"] if busy else ["!disabled"]
        for widget in (self.user_entry, self.password_entry, self.submit_button, self.back_button):
            widget.state(flag)
        self.error_label.configure(text=CHECKING if busy else "",
                                   foreground=TOKENS["text_muted"] if busy else TOKENS["critical"])

    def _checked(self, result) -> None:
        self._set_busy(False)
        if result.ok:
            from nexus_desktop.ui.screens.hermes_login import HermesLoginScreen

            self.user_entry.delete(0, "end")
            self.app.advanced.unlock()
            self.app.show(HermesLoginScreen)
            return
        self.error_label.configure(text=result.message, foreground=TOKENS["critical"])
        if result.wait_s:
            self._start_wait(result.wait_s, result.message)
        else:
            self.password_entry.focus_set()

    def _failed(self, _exc: Exception) -> None:
        self._set_busy(False)
        self.error_label.configure(text="No se pudo verificar el acceso. Inténtalo de nuevo.")

    # --- espera por intentos fallidos ---

    def _start_wait(self, seconds: int, message: str) -> None:
        self._wait_left = seconds
        for widget in (self.user_entry, self.password_entry, self.submit_button):
            widget.state(["disabled"])
        self._tick()

    def _tick(self) -> None:
        self._tick_id = None
        if self._wait_left <= 0:
            for widget in (self.user_entry, self.password_entry, self.submit_button):
                widget.state(["!disabled"])
            self.error_label.configure(text="")
            self.user_entry.focus_set()
            return
        self.error_label.configure(text=f"Demasiados intentos. Espera {self._wait_left} s.",
                                   foreground=TOKENS["critical"])
        self._wait_left -= 1
        self._tick_id = self.after(1000, self._tick)

    def _cancel_tick(self) -> None:
        if self._tick_id is not None:
            try:
                self.after_cancel(self._tick_id)
            except Exception:
                pass
            self._tick_id = None
