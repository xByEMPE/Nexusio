"""Compuerta de acceso a «Ajustes avanzados» (módulo puro, sin Tk ni red).

IMPORTANTE (honestidad): es una compuerta DISUASORIA, no seguridad fuerte. La app se distribuye
como ejecutable: quien lo extraiga puede leer este módulo y saltarse la verificación. Lo que sí
logra es que ni el correo ni la contraseña estén en claro en el código o el repo (solo un
PBKDF2-HMAC-SHA256 de «correo_en_minúsculas + NUL + contraseña»), que la comparación sea de
tiempo constante, que el mensaje de fallo no diga qué campo falló y que los intentos repetidos
se frenen con una espera creciente (en memoria).

Nada de lo tecleado se escribe en logs ni en disco.
"""
from __future__ import annotations

import hashlib
import hmac
import time
from dataclasses import dataclass
from typing import Callable

INVALID_MESSAGE = "Credenciales no válidas"
MAX_ATTEMPTS = 3        # fallos seguidos antes de la primera espera
BASE_LOCKOUT_S = 30     # primera espera; se duplica en cada tanda de MAX_ATTEMPTS fallos
MAX_LOCKOUT_S = 900


@dataclass(frozen=True)
class GateParams:
    salt: bytes
    iterations: int
    digest: bytes


# Parámetros reales (ya calculados; no contienen el correo ni la contraseña).
DEFAULT_PARAMS = GateParams(
    salt=bytes.fromhex("883f811091cd537ecce24d7fa11612ff"),
    iterations=600_000,
    digest=bytes.fromhex("204812229fffd54cb2d024a4d7c59d3f996f7c19ce0460b7fb04d18403978e70"),
)


def normalize_email(email: str) -> str:
    return (email or "").strip().lower()


def derive(email: str, password: str, salt: bytes, iterations: int) -> bytes:
    """PBKDF2-HMAC-SHA256 de (correo normalizado + NUL + contraseña). Sirve para generar
    parámetros de prueba; la contraseña se usa tal cual (sin recortar)."""
    secret = (normalize_email(email) + "\0" + (password or "")).encode("utf-8")
    return hashlib.pbkdf2_hmac("sha256", secret, salt, iterations)


def verify(email: str, password: str, params: GateParams = DEFAULT_PARAMS) -> bool:
    """True si el par correo/contraseña coincide con `params` (comparación de tiempo constante)."""
    return hmac.compare_digest(derive(email, password, params.salt, params.iterations), params.digest)


@dataclass(frozen=True)
class GateResult:
    ok: bool
    message: str = ""
    wait_s: int = 0  # >0: bloqueado; segundos que faltan


class AttemptLimiter:
    """Cuenta fallos seguidos (en memoria) y fija esperas crecientes: 30 s tras 3 fallos,
    60 s tras 6, 120 s tras 9… (tope 15 min). Mientras dura la espera no se evalúan credenciales."""

    def __init__(self, max_attempts: int = MAX_ATTEMPTS, base_s: int = BASE_LOCKOUT_S,
                 cap_s: int = MAX_LOCKOUT_S, clock: Callable[[], float] = time.monotonic) -> None:
        self.max_attempts, self.base_s, self.cap_s, self._clock = max_attempts, base_s, cap_s, clock
        self.failures = 0
        self._locked_until = 0.0

    def remaining(self) -> int:
        left = self._locked_until - self._clock()
        return int(left) + (1 if left > int(left) else 0) if left > 0 else 0

    def record_failure(self) -> None:
        self.failures += 1
        if self.failures % self.max_attempts == 0:
            tier = self.failures // self.max_attempts - 1
            self._locked_until = self._clock() + min(self.base_s * 2 ** tier, self.cap_s)

    def record_success(self) -> None:
        self.failures = 0
        self._locked_until = 0.0


class Gate:
    """Verificación con límite de intentos. `check` es lento (PBKDF2): llamarlo en un hilo."""

    def __init__(self, params: GateParams = DEFAULT_PARAMS, limiter: AttemptLimiter | None = None) -> None:
        self.params = params
        self.limiter = limiter or AttemptLimiter()

    def check(self, email: str, password: str) -> GateResult:
        wait = self.limiter.remaining()
        if wait:
            return GateResult(False, f"Demasiados intentos. Espera {wait} s antes de volver a intentarlo.", wait)
        if verify(email, password, self.params):
            self.limiter.record_success()
            return GateResult(True)
        self.limiter.record_failure()
        wait = self.limiter.remaining()
        if wait:
            return GateResult(False, f"{INVALID_MESSAGE}. Demasiados intentos: espera {wait} s.", wait)
        return GateResult(False, INVALID_MESSAGE)
