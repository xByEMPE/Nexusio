"""Clasificación de errores de la API de Hermes (módulo puro, sin red ni Tk).

Hermes no documenta sus códigos ni cuerpos de error, así que la clasificación combina el CÓDIGO
HTTP, el TIPO DE OPERACIÓN y PALABRAS CLAVE del cuerpo (español/inglés, sin acentos ni
mayúsculas). Cuando el cuerpo no dice nada, se usa el criterio por defecto de la tabla.

Tabla de casos (se evalúan en este orden; gana la primera que aplique):

 operación | HTTP                | cuerpo                              | clase
 ----------|---------------------|-------------------------------------|------------------------------
 auth      | 400/401             | (cualquiera)                        | AUTH_INVALID (credenciales)
 auth      | 5xx / 408 / 429     | -                                   | SERVER (transitorio)
 *         | 401                 | -                                   | AUTH_EXPIRED (renovar 1 vez)
 *         | 5xx, 408, 429       | -                                   | SERVER (transitorio, reintento)
 *         | 403                 | closed / cerrad                     | INSPECTION_CLOSED
 *         | 403                 | supplier / proveedor                | INSPECTION_OTHER_SUPPLIER
 *         | 403                 | otro                                | FORBIDDEN
 image     | 400/404/409/422     | exif / fnumber / focallength / date | EXIF_INCOMPLETE (nombra imagen)
 *         | 400/404/409/422     | closed / cerrad                     | INSPECTION_CLOSED
 *         | 400/404/409/422     | supplier / proveedor                | INSPECTION_OTHER_SUPPLIER
 *         | 400/404/409/422     | inspección + («no existe» o 404)    | INSPECTION_NOT_FOUND
 *         | 400/404/409/422     | menciona blade / pala               | BLADE_NOT_FOUND
 *         | 400/404/409/422     | menciona sequence / secuencia / side| SEQUENCE_NOT_FOUND
 *         | 400/404/409/422     | turbina + («no existe» o HTTP 404)  | TURBINE_NOT_FOUND (run)
 sequence/ | 400/404/422         | vacío o sin pistas                  | REQUEST_REJECTED (ambiguo: turbina,
 complete  |                     |                                     |  inspección o datos). scope «sequence»;
           |                     |                                     |  «run» si es la sonda o es complete
 image     | 404                 | vacío o sin pistas                  | SEQUENCE_NOT_FOUND
 *         | otro 4xx            | -                                   | REJECTED (Hermes lo rechazó)
 (excepción) timeout / SSL / DNS / conexión                           | NETWORK_* (transitorio, salvo SSL)

`scope` dice hasta dónde llega el fallo: "run" (nada se puede subir: se aborta la subida),
"sequence" (esa secuencia no se puede subir) o "image" (solo esa imagen).
Solo `retryable` (5xx, 408, 429, timeouts, red) se reintenta con retroceso; los 4xx son definitivos.
"""
from __future__ import annotations

import json
import re
import socket
import ssl
import unicodedata
from dataclasses import dataclass, field
from enum import Enum

import requests


class Kind(str, Enum):
    AUTH_INVALID = "auth_invalid"
    AUTH_EXPIRED = "auth_expired"
    FORBIDDEN = "forbidden"
    INSPECTION_NOT_FOUND = "inspection_not_found"
    INSPECTION_CLOSED = "inspection_closed"
    INSPECTION_OTHER_SUPPLIER = "inspection_other_supplier"
    TURBINE_NOT_FOUND = "turbine_not_found"
    BLADE_NOT_FOUND = "blade_not_found"
    SEQUENCE_NOT_FOUND = "sequence_not_found"
    EXIF_INCOMPLETE = "exif_incomplete"
    REQUEST_REJECTED = "request_rejected"  # rechazo sin pista clara (turbina, inspección o datos)
    INVALID_INPUT = "invalid_input"        # nombre no seguro para la URL (lo rechaza el cliente)
    SERVER = "server"
    REJECTED = "rejected"
    NETWORK_TIMEOUT = "network_timeout"
    NETWORK_DNS = "network_dns"
    NETWORK_SSL = "network_ssl"
    NETWORK = "network"
    UNKNOWN = "unknown"


NETWORK_KINDS = frozenset({Kind.NETWORK_TIMEOUT, Kind.NETWORK_DNS, Kind.NETWORK_SSL, Kind.NETWORK})


@dataclass(frozen=True)
class Context:
    """De qué recurso se trata (para armar el mensaje)."""
    inspection_id: int | str | None = None
    turbine: str | None = None
    blade: str | None = None
    side: str | None = None
    image: str | None = None


@dataclass(frozen=True)
class ErrorInfo:
    kind: Kind
    message: str            # en español, accionable
    retryable: bool = False
    scope: str = "image"    # "run" | "sequence" | "image"
    refresh_token: bool = False
    status: int | None = None
    missing_exif: tuple[str, ...] = field(default_factory=tuple)


def _norm(text: str) -> str:
    text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii")
    return text.lower()


def _has(text: str, *words: str) -> bool:
    """True si el texto contiene alguna palabra (fragmentos regex; empiezan en límite de palabra,
    así «validation» no cuenta como «date» ni «inside» como «side»)."""
    return re.search(r"\b(?:" + "|".join(words) + ")", text) is not None


_EXIF_FIELDS = (("Date", ("datetimeoriginal", r"date\b")), ("FNumber", ("fnumber", "f-number", "f number")),
                ("FocalLengthIn35mmFormat", ("focallengthin35mm", "focal length in 35", "focallength")))


def _missing_exif(body: str) -> tuple[str, ...]:
    return tuple(name for name, keys in _EXIF_FIELDS if _has(body, *keys))


def _where(ctx: Context) -> str:
    bits = []
    if ctx.blade:
        bits.append(f"pala {ctx.blade}")
    if ctx.side:
        bits.append(ctx.side)
    return f" ({', '.join(bits)})" if bits else ""


def _http(status: int | None) -> str:
    return f"HTTP {status}" if status is not None else "sin código HTTP"


def _turbine_msg(ctx: Context, status: int | None) -> str:
    return (f'La turbina "{ctx.turbine}" no existe en la inspección {ctx.inspection_id} según Hermes '
            f"({_http(status)}). Verifica el nombre exacto tal como está en Hermes (mayúsculas, ceros, "
            "guiones) o el ID de inspección.")


def _validation_errors(body: str) -> str | None:
    """Errores de validación de modelo (ProblemDetails con «errors») como «Campo: motivo; …»."""
    try:
        errors = json.loads(body).get("errors")
    except (ValueError, AttributeError):
        return None
    if not isinstance(errors, dict) or not errors:
        return None
    return "; ".join(f"{k}: {' '.join(map(str, v)) if isinstance(v, list) else v}" for k, v in errors.items())


def classify_error(op: str, status: int | None, body: str = "", ctx: Context = Context(),
                   probe: bool = False) -> ErrorInfo:
    """Clasifica una respuesta HTTP de error. `op`: "auth", "sequence", "image" o "complete".
    `probe`: es el primer POST de metadatos de la subida (sonda); un rechazo ambiguo ahí aborta todo."""
    b = _norm(body)
    s = status
    ins = ctx.inspection_id

    if op == "auth":
        if s in (400, 401):
            return ErrorInfo(Kind.AUTH_INVALID, "Hermes no aceptó el correo o la contraseña "
                             f"({_http(s)}). Usa las credenciales que te asignó Hermes.", scope="run", status=s)
        if s is not None and (s >= 500 or s in (408, 429)):
            return ErrorInfo(Kind.SERVER, "El servidor de inicio de sesión de Hermes no respondió bien "
                             f"({_http(s)}). Inténtalo de nuevo en unos minutos.", True, "run", status=s)
        return ErrorInfo(Kind.REJECTED, f"Hermes rechazó el inicio de sesión ({_http(s)}).", scope="run", status=s)

    if s == 401:
        return ErrorInfo(Kind.AUTH_EXPIRED, "La sesión de Hermes venció o el token no es válido "
                         "(HTTP 401). Se intenta renovar una vez; si falla, inicia sesión de nuevo.",
                         scope="run", refresh_token=True, status=s)
    if s is not None and (s >= 500 or s in (408, 429)):
        return ErrorInfo(Kind.SERVER, f"Hermes tuvo un fallo temporal ({_http(s)}). Se reintenta; si "
                         "persiste, vuelve a intentarlo más tarde.", True, "image", status=s)

    closed = _has(b, "closed", "cerrad", "no longer accept", "not open")
    other = _has(b, "supplier", "proveedor", "another vendor", "different vendor", "not assigned")
    if s == 403:
        if closed:
            return ErrorInfo(Kind.INSPECTION_CLOSED, f"La inspección {ins} está cerrada para carga en Hermes "
                             "(HTTP 403). Pide al gestor de la inspección que la reabra.", scope="run", status=s)
        if other:
            return ErrorInfo(Kind.INSPECTION_OTHER_SUPPLIER, f"La inspección {ins} no está asignada a tu "
                             "cuenta de proveedor según Hermes (HTTP 403). Revisa el ID de inspección.",
                             scope="run", status=s)
        return ErrorInfo(Kind.FORBIDDEN, "Hermes negó el permiso (HTTP 403): tu cuenta no tiene el rol de "
                         "proveedor o no tiene acceso a esta inspección. Si el token venció, vuelve a iniciar "
                         "sesión.", scope="run", refresh_token=True, status=s)

    invalid = _validation_errors(body) if s in (400, 422) else None
    if invalid and not _has(_norm(invalid), "not found", "no existe", "does not exist", "closed", "supplier", "exif"):
        # Datos mal formados: no es que falte la turbina o la pala.
        return ErrorInfo(Kind.REQUEST_REJECTED, f"Hermes rechazó los datos enviados{_where(ctx)} ({_http(s)}): "
                         f"{invalid}", scope="run" if (probe or op == "complete") else
                         ("image" if op == "image" else "sequence"), status=s)

    if s in (400, 404, 409, 422):
        if op == "image" and _has(b, "exif", "fnumber", "focallength", "f-number", "datetimeoriginal", r"date\b"):
            missing = _missing_exif(b)
            what = ", ".join(missing) if missing else "Date, FNumber o FocalLengthIn35mmFormat"
            return ErrorInfo(Kind.EXIF_INCOMPLETE, f'La imagen "{ctx.image}" no tiene EXIF completo para '
                             f"Hermes (falta: {what}). Hermes exige Date, FNumber y FocalLengthIn35mmFormat.",
                             scope="image", status=s, missing_exif=missing)
        if closed:
            return ErrorInfo(Kind.INSPECTION_CLOSED, f"La inspección {ins} está cerrada para carga en Hermes "
                             f"({_http(s)}). Pide al gestor de la inspección que la reabra.", scope="run", status=s)
        if other:
            return ErrorInfo(Kind.INSPECTION_OTHER_SUPPLIER, f"La inspección {ins} pertenece a otro proveedor "
                             f"según Hermes ({_http(s)}). Revisa el ID de inspección.", scope="run", status=s)
        not_found = _has(b, "not found", "no existe", "does not exist", "doesn't exist", "not exist", "inexist",
                         "no encontrad", "unknown", "desconocid")
        if _has(b, "turbine", "turbina", r"wtg\b", "aerogenerador") and (not_found or s == 404):
            return ErrorInfo(Kind.TURBINE_NOT_FOUND, _turbine_msg(ctx, s), scope="run", status=s)
        if _has(b, "inspection", "inspeccion") and (not_found or s == 404):
            return ErrorInfo(Kind.INSPECTION_NOT_FOUND, f"La inspección {ins} no existe en Hermes "
                             f"({_http(s)}) o no es visible para tu cuenta. Verifica el ID de inspección.",
                             scope="run", status=s)
        if _has(b, "blade", r"pala\b"):
            return ErrorInfo(Kind.BLADE_NOT_FOUND, f"La pala {ctx.blade} no existe en la turbina "
                             f'"{ctx.turbine}" de la inspección {ins} según Hermes ({_http(s)}). Revisa la '
                             "posición de la pala (A, B, C).", scope="sequence", status=s)
        if _has(b, "sequence", "secuencia", "bladeside", "blade side", r"side\b", r"lado\b"):
            return ErrorInfo(Kind.SEQUENCE_NOT_FOUND, f"La secuencia{_where(ctx)} no existe en Hermes "
                             f"({_http(s)}). Hay que enviar sus metadatos antes de subir imágenes.",
                             scope="sequence", status=s)
        if op in ("sequence", "complete") and s in (400, 404, 422):
            # Sin pista explícita no se afirma que la turbina no exista: puede ser la turbina, la
            # inspección o los datos enviados. Solo la sonda (o completar) aborta todo.
            return ErrorInfo(Kind.REQUEST_REJECTED, f"Hermes rechazó la solicitud ({_http(s)}): puede ser el "
                             "nombre de la turbina, el ID de inspección o los datos enviados. Revisa la respuesta "
                             "completa más abajo.", scope="run" if (probe or op == "complete") else "sequence",
                             status=s)
        if op == "image" and s == 404:
            return ErrorInfo(Kind.SEQUENCE_NOT_FOUND, f'Hermes no encontró la ruta de la imagen "{ctx.image}"'
                             f"{_where(ctx)} (HTTP 404): la secuencia, la pala o la turbina pueden no existir. "
                             "Revisa el nombre de la turbina y el ID de inspección.", scope="sequence", status=s)
        return ErrorInfo(Kind.REJECTED, f"Hermes rechazó la solicitud ({_http(s)}). Revisa la respuesta "
                         "completa en el registro.", scope="image", status=s)
    return ErrorInfo(Kind.REJECTED if s and 400 <= s < 500 else Kind.UNKNOWN,
                     f"Respuesta inesperada de Hermes ({_http(s)}). Revisa la respuesta completa en el registro.",
                     scope="image", status=s)


def classify_exception(exc: BaseException) -> ErrorInfo:
    """Clasifica una excepción de `requests` (sin respuesta HTTP)."""
    text = _norm(f"{type(exc).__name__} {exc}")
    if isinstance(exc, (requests.exceptions.SSLError, ssl.SSLError)):
        return ErrorInfo(Kind.NETWORK_SSL, "Error de certificado o conexión segura (SSL) con Hermes. Revisa la "
                         "fecha del equipo, el antivirus o el proxy de la red. No se reintenta.", False, "run")
    if isinstance(exc, requests.exceptions.Timeout):
        return ErrorInfo(Kind.NETWORK_TIMEOUT, "Hermes no respondió a tiempo (timeout). Se reintenta; si "
                         "persiste, revisa tu conexión.", True, "image")
    dns = _has(text, "getaddrinfo", "name or service not known", "nameresolution", "nodename nor servname",
               "temporary failure in name resolution")
    if dns or isinstance(exc, socket.gaierror):
        return ErrorInfo(Kind.NETWORK_DNS, "No se pudo resolver la dirección de Hermes (DNS). Revisa tu "
                         "conexión a internet, la VPN o el proxy.", True, "image")
    if isinstance(exc, requests.exceptions.RequestException):
        return ErrorInfo(Kind.NETWORK, "No se pudo conectar con Hermes. Revisa tu conexión a internet.",
                         True, "image")
    return ErrorInfo(Kind.UNKNOWN, f"Error inesperado al hablar con Hermes ({type(exc).__name__}).", False, "image")
