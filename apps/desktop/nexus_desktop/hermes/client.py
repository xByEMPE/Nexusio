"""Cliente de la API Data Import v2 de Hermes (SSO + API) con `requests`.

- Token en memoria (nunca en disco). Se renueva si está por vencer (`expires_in`) o ante un 401/403
  (una vez por petición). Hermes no documenta refresh_token: la renovación repite el inicio de
  sesión con las credenciales que el usuario tecleó, que se conservan SOLO en memoria mientras
  dura la sesión (se borran en `logout()`).
- Timeouts siempre. Reintentos acotados con retroceso exponencial SOLO para fallos transitorios
  (5xx, 408, 429, timeout, red); nunca para 4xx definitivos.
- Cada petición fallida se registra completa: método, URL, código, cabeceras relevantes de la
  respuesta, cuerpo íntegro (hasta 64 KB, indicando si se truncó) y el JSON enviado en metadatos.
  Nunca se registran Authorization, contraseñas ni tokens (cabeceras de solicitud no se vuelcan y
  todo pasa por el `Scrubber`).
- Los segmentos de URL (turbina, imagen) se codifican con `urllib.parse.quote`.
"""
from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote

import requests

from nexus_desktop.hermes.errors import Context, ErrorInfo, Kind, classify_error, classify_exception
from nexus_desktop.hermes.logsink import Scrubber

AUTH_URL = "https://sgre.sso.namc-hermes.com/connect/token"
BASE_URL = "https://sgre.dataimportapi.namc-hermes.com/api/v2"
CLIENT_ID = "data_import_api"

AUTH_TIMEOUT_S = 15
META_TIMEOUT_S = (15, 30)      # (conexión, lectura)
IMAGE_TIMEOUT_S = (15, 120)
COMPLETE_TIMEOUT_S = (15, 30)
MAX_BODY_BYTES = 64 * 1024
MAX_RETRIES = 2                # reintentos tras el primer intento (3 intentos en total)
BACKOFF_BASE_S = 2.0           # 2 s, 4 s, …
RENEW_MARGIN_S = 120
DEFAULT_EXPIRES_S = 3600
RELEVANT_HEADERS = ("Content-Type", "WWW-Authenticate", "Retry-After", "X-Request-Id", "X-Correlation-Id",
                    "Request-Id", "Traceparent", "Date", "Server", "Content-Length", "Location")

Log = Callable[..., None]  # (nivel, texto, exc=None)


class HermesApiError(Exception):
    """Error de la API ya clasificado. `str(exc)` es el mensaje en español para el usuario;
    `detail` trae la respuesta completa (ya sin secretos) para el registro."""

    def __init__(self, info: ErrorInfo, detail: str = "") -> None:
        super().__init__(info.message)
        self.info = info
        self.detail = detail


class HermesClient:
    def __init__(self, *, http: Any = None, log: Log | None = None, scrubber: Scrubber | None = None,
                 sleep: Callable[[float], None] | None = None, clock: Callable[[], float] = time.monotonic,
                 max_retries: int = MAX_RETRIES, backoff_base: float = BACKOFF_BASE_S,
                 cancel: threading.Event | None = None, auth_url: str = AUTH_URL, base_url: str = BASE_URL) -> None:
        self.http = http if http is not None else requests.Session()
        self.scrub = scrubber or Scrubber()
        self._log: Log = log or (lambda level, text, exc=None: None)
        self._sleep_fn = sleep
        self._clock = clock
        self.max_retries, self.backoff_base = max_retries, backoff_base
        self.cancel = cancel
        self.auth_url, self.base_url = auth_url.rstrip("/"), base_url.rstrip("/")
        self.email: str | None = None
        self._password: str | None = None
        self._token: str | None = None
        self._expires_at = 0.0

    # --- sesión ---

    @property
    def logged_in(self) -> bool:
        return self._token is not None

    def set_log(self, log: Log | None) -> None:
        self._log = log or (lambda level, text, exc=None: None)

    def logout(self) -> None:
        self._token = self._password = self.email = None
        self._expires_at = 0.0
        self.scrub.clear()

    def login(self, email: str, password: str) -> None:
        """Inicia sesión en el SSO. Lanza HermesApiError (mensaje en español) si falla."""
        email = email.strip()
        self.scrub.add(password)
        self._log("info", f"Iniciando sesión en Hermes como {email}…")
        self._authenticate(email, password)
        self.email, self._password = email, password
        self._log("success", "Sesión de Hermes iniciada.")

    def _authenticate(self, email: str, password: str) -> None:
        attempt = 0
        while True:
            try:
                resp = self.http.request("POST", self.auth_url, timeout=AUTH_TIMEOUT_S, data={
                    "grant_type": "password", "client_id": CLIENT_ID, "username": email, "password": password})
            except requests.RequestException as exc:
                info = classify_exception(exc)
                self._log_exception("POST", self.auth_url, exc, info)
                if info.retryable and attempt < self.max_retries and not self._cancelled():
                    attempt += 1
                    self._backoff(attempt, info.message)
                    continue
                raise self._err(info, str(exc)) from exc
            if 200 <= resp.status_code < 300:
                break
            body = self._body(resp)
            info = classify_error("auth", resp.status_code, body[0], Context())
            detail = self._log_failure("POST", self.auth_url, resp, None, body, info)
            if info.retryable and attempt < self.max_retries and not self._cancelled():
                attempt += 1
                self._backoff(attempt, info.message)
                continue
            raise self._err(info, detail)
        try:
            data = resp.json()
            token = data["access_token"]
            expires = float(data.get("expires_in") or DEFAULT_EXPIRES_S)
        except (ValueError, KeyError, TypeError, AttributeError):
            info = ErrorInfo(Kind.UNKNOWN, "Hermes respondió al inicio de sesión sin un token válido. "
                             "Revisa el registro y vuelve a intentarlo.", scope="run", status=resp.status_code)
            detail = self._log_failure("POST", self.auth_url, resp, None, self._body(resp), info, success_body=False)
            raise self._err(info, detail) from None
        self.scrub.add(token)
        self._token = token
        self._expires_at = self._clock() + expires

    def _renew(self) -> None:
        if not (self.email and self._password):
            raise HermesApiError(ErrorInfo(Kind.AUTH_EXPIRED, "La sesión de Hermes venció. Inicia sesión de "
                                           "nuevo.", scope="run", status=401))
        self._log("warning", "El token de Hermes venció o fue rechazado: se renueva la sesión una vez…")
        self._authenticate(self.email, self._password)
        self._log("info", "Token de Hermes renovado.")

    def _err(self, info: ErrorInfo, detail: str = "") -> HermesApiError:
        """Error con el detalle ya pasado por el Scrubber (nunca lleva contraseña ni token)."""
        return HermesApiError(info, self.scrub(detail))

    # --- URLs ---

    @staticmethod
    def _segment(label: str, value, scope: str) -> str:
        """Segmento de URL seguro: rechaza vacío, «.», «..», «/», «\\», «?» y caracteres de control
        (la validación de la pantalla no basta: el cliente no debe confiar en quien lo llame)."""
        text = str(value)
        bad = (not text or text in (".", "..") or any(c in text for c in "/\\?")
               or any(ord(c) < 32 or ord(c) == 127 for c in text))
        if bad:
            raise HermesApiError(ErrorInfo(Kind.INVALID_INPUT, f"El {label} {text!r} no es válido para la URL "
                                           "de Hermes (vacío, punto, «..», barras, «?» o caracteres de control).",
                                           scope=scope))
        return quote(text, safe="")

    def _turbine_url(self, inspection_id: int | str, turbine: str) -> str:
        return (f"{self.base_url}/inspections/{self._segment('ID de inspección', inspection_id, 'run')}"
                f"/turbines/{self._segment('nombre de turbina', turbine, 'run')}")

    def sequences_url(self, inspection_id, turbine: str, blade: str) -> str:
        return (f"{self._turbine_url(inspection_id, turbine)}/blades/"
                f"{self._segment('nombre de pala', blade, 'sequence')}/sequences")

    def image_url(self, inspection_id, turbine: str, blade: str, side: str, image_name: str) -> str:
        return (f"{self.sequences_url(inspection_id, turbine, blade)}/{self._segment('lado', side, 'sequence')}"
                f"/images/{self._segment('nombre de imagen', image_name, 'image')}/")

    def complete_url(self, inspection_id, turbine: str) -> str:
        return f"{self._turbine_url(inspection_id, turbine)}/complete"

    # --- operaciones de la API ---

    def post_sequence(self, inspection_id, turbine: str, blade: str, sequence: dict,
                      side: str | None = None, probe: bool = False) -> None:
        """Metadatos de la secuencia (reemplaza la existente: luego hay que resubir sus imágenes)."""
        ctx = Context(inspection_id, turbine, blade, side)
        self._send("sequence", "POST", self.sequences_url(inspection_id, turbine, blade), ctx,
                   json_payload=sequence, timeout=META_TIMEOUT_S, probe=probe)

    def upload_image(self, inspection_id, turbine: str, blade: str, side: str, path: Path) -> None:
        ctx = Context(inspection_id, turbine, blade, side, Path(path).name)
        self._send("image", "POST", self.image_url(inspection_id, turbine, blade, side, Path(path).name), ctx,
                   file_path=Path(path), timeout=IMAGE_TIMEOUT_S)

    def complete_turbine(self, inspection_id, turbine: str) -> None:
        self._send("complete", "POST", self.complete_url(inspection_id, turbine),
                   Context(inspection_id, turbine), timeout=COMPLETE_TIMEOUT_S)

    # --- núcleo ---

    def _cancelled(self) -> bool:
        return self.cancel is not None and self.cancel.is_set()

    def _backoff(self, attempt: int, reason: str) -> None:
        delay = self.backoff_base * 2 ** (attempt - 1)
        self._log("warning", f"Reintento {attempt}/{self.max_retries} en {delay:g} s: {reason}")
        if self._sleep_fn is not None:
            self._sleep_fn(delay)
        elif self.cancel is not None:
            self.cancel.wait(delay)
        else:
            time.sleep(delay)

    def _ensure_token(self) -> str:
        if self._token is None:
            raise HermesApiError(ErrorInfo(Kind.AUTH_EXPIRED, "No hay sesión de Hermes. Inicia sesión.",
                                           scope="run", status=401))
        if self._clock() >= self._expires_at - RENEW_MARGIN_S and self._password:
            self._renew()
        return self._token

    def _send(self, op: str, method: str, url: str, ctx: Context, *, json_payload: dict | None = None,
              file_path: Path | None = None, timeout=META_TIMEOUT_S, probe: bool = False) -> requests.Response:
        attempt = 0
        renewed = False
        while True:
            token = self._ensure_token()
            handle = None
            kwargs: dict[str, Any] = {"headers": {"Authorization": f"Bearer {token}"}, "timeout": timeout}
            try:
                if json_payload is not None:
                    kwargs["json"] = json_payload
                if file_path is not None:
                    handle = open(file_path, "rb")
                    # La API v2 lee el cuerpo como los bytes del JPG: un formulario multipart se rechaza
                    # con «Image data is not valid JPG image file».
                    kwargs["data"] = handle
                    kwargs["headers"]["Content-Type"] = "image/jpeg"
                resp = self.http.request(method, url, **kwargs)
            except requests.RequestException as exc:  # (es subclase de OSError: va primero)
                info = classify_exception(exc)
                self._log_exception(method, url, exc, info)
                if info.retryable and attempt < self.max_retries and not self._cancelled():
                    attempt += 1
                    self._backoff(attempt, info.message)
                    continue
                raise self._err(info, str(exc)) from exc
            except OSError as exc:  # no es de red: no se pudo abrir el archivo de la imagen
                info = ErrorInfo(Kind.UNKNOWN, f'No se pudo leer el archivo "{file_path}": {exc.strerror or exc}.',
                                 scope="image")
                self._log("error", info.message, exc)
                raise self._err(info, str(exc)) from exc
            finally:
                if handle is not None:
                    handle.close()
            if 200 <= resp.status_code < 300:
                return resp
            body = self._body(resp)
            info = classify_error(op, resp.status_code, body[0], ctx, probe)
            detail = self._log_failure(method, url, resp, json_payload, body, info)
            if info.refresh_token and not renewed and self._password:
                renewed = True
                self._renew()  # si falla, lanza HermesApiError con su propio mensaje
                continue
            if info.retryable and attempt < self.max_retries and not self._cancelled():
                attempt += 1
                self._backoff(attempt, info.message)
                continue
            raise self._err(info, detail)

    # --- registro ---

    @staticmethod
    def _body(resp: Any) -> tuple[str, int, bool]:
        """(texto, bytes totales, truncado). Cuerpo íntegro hasta MAX_BODY_BYTES."""
        raw = getattr(resp, "content", b"") or b""
        if isinstance(raw, str):
            raw = raw.encode("utf-8", errors="replace")
        truncated = len(raw) > MAX_BODY_BYTES
        return raw[:MAX_BODY_BYTES].decode("utf-8", errors="replace"), len(raw), truncated

    def _log_failure(self, method: str, url: str, resp: Any, payload: dict | None, body: tuple[str, int, bool],
                     info: ErrorInfo, success_body: bool = True) -> str:
        text, total, truncated = body
        headers = getattr(resp, "headers", {}) or {}
        shown = [f"  {name}: {headers.get(name)}" for name in RELEVANT_HEADERS if headers.get(name) is not None]
        lines = [f"Petición fallida: {method} {url} -> HTTP {resp.status_code}",
                 "Cabeceras de la respuesta:" if shown else "Cabeceras de la respuesta: (ninguna relevante)", *shown]
        if payload is not None:
            lines.append("JSON enviado: " + json.dumps(payload, ensure_ascii=False))
        note = f" (TRUNCADO a {MAX_BODY_BYTES} de {total} bytes)" if truncated else f" ({total} bytes)"
        if success_body:
            lines.append(f"Cuerpo completo de la respuesta{note}:")
            lines.append(text if text else "(vacío)")
        else:
            lines.append(f"Cuerpo de la respuesta omitido por contener un token válido ({total} bytes).")
        detail = self.scrub("\n".join(lines))
        self._log("error", f"{self.scrub(info.message)}\n{detail}")
        return detail

    def _log_exception(self, method: str, url: str, exc: BaseException, info: ErrorInfo) -> None:
        """Error sin respuesta HTTP: mensaje claro + excepción completa (traza) en el archivo."""
        self._log("error", f"{info.message}\nPetición sin respuesta: {method} {url}\n"
                           f"Excepción: {type(exc).__module__}.{type(exc).__name__}: {exc}", exc)
