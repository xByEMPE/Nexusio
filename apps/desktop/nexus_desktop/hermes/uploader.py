"""Ejecución de la subida a Hermes con callbacks de progreso, registro y cancelación (sin Tk).

Reglas:
- Por cada secuencia: 1) metadatos (`POST .../sequences`; si ya existía, Hermes borra lo anterior),
  2) sus imágenes una por una. El POST de metadatos de la PRIMERA secuencia hace de sonda: si la
  turbina, la inspección o los permisos están mal, falla ahí, antes de subir ninguna imagen.
- Un error de alcance «run» (turbina/inspección/permisos/sesión/red caída) aborta TODO; uno de
  «sequence» omite esa secuencia; uno de «image» solo esa imagen. Tras CONSECUTIVE_IMAGE_FAILS
  imágenes seguidas fallidas también se aborta (algo sistémico falla).
- La turbina se marca «complete» SOLO si todas las secuencias del plan y todas sus imágenes
  subieron bien, no hubo bloqueadas ni omitidas (carpeta sin fotos de algún lado), ni se canceló.
  Si no, NO se completa y el resumen lo dice. Completar a mano es una decisión del usuario.
- Reintento: `run()` con el mismo `UploadState` solo hace lo pendiente (secuencias sin metadatos
  y las imágenes fallidas), sin reenviar los metadatos de lo ya enviado (eso borraría las imágenes
  de la secuencia en Hermes). `restart=` fuerza reenviar todo (la pantalla advierte antes).
"""
from __future__ import annotations

import json
import threading
from dataclasses import dataclass, field
from typing import Callable, Iterable

from nexus_desktop.hermes.client import HermesApiError, HermesClient
from nexus_desktop.hermes.errors import NETWORK_KINDS, ErrorInfo
from nexus_desktop.hermes.plan import SequencePlan, UploadPlan

CONSECUTIVE_IMAGE_FAILS = 5

Log = Callable[..., None]  # (nivel, texto, exc=None)
Progress = Callable[[int, int, str], None]  # (hechas, total, texto)


@dataclass
class SequenceState:
    meta_ok: bool = False
    done: set[str] = field(default_factory=set)
    failed: dict[str, str] = field(default_factory=dict)  # imagen -> motivo
    error: str | None = None                               # fallo de metadatos


@dataclass
class UploadState:
    """Lo ya enviado en esta sesión (para reintentar solo lo fallido y avisar antes de re-subir)."""
    sequences: dict[tuple[str, str], SequenceState] = field(default_factory=dict)
    completed: bool = False

    def get(self, key: tuple[str, str]) -> SequenceState:
        return self.sequences.setdefault(key, SequenceState())

    def sent_keys(self) -> list[tuple[str, str]]:
        return [k for k, s in self.sequences.items() if s.meta_ok]

    def has_failures(self) -> bool:
        return any(s.failed or s.error for s in self.sequences.values())


@dataclass
class FailedItem:
    sequence: str
    image: str | None   # None: falló la secuencia (metadatos)
    reason: str


@dataclass
class UploadReport:
    ok_images: int = 0
    sequences_ok: int = 0
    sequences_total: int = 0
    failed: list[FailedItem] = field(default_factory=list)
    skipped: list[tuple[str, str]] = field(default_factory=list)  # (secuencia, motivo)
    cancelled: bool = False
    aborted: str | None = None
    completed: bool = False
    complete_error: str | None = None
    all_ok: bool = False

    def lines(self) -> list[str]:
        out = [f"Imágenes subidas OK en esta corrida: {self.ok_images}.",
               f"Secuencias completas: {self.sequences_ok} de {self.sequences_total}.",
               f"Imágenes/secuencias fallidas: {len(self.failed)}.",
               f"Secuencias omitidas: {len(self.skipped)}."]
        if self.aborted:
            out.append(f"Subida detenida: {self.aborted}")
        if self.cancelled:
            out.append("Subida cancelada por el usuario.")
        for item in self.failed:
            what = f"{item.sequence} · {item.image}" if item.image else f"{item.sequence} (metadatos)"
            out.append(f"  FALLÓ {what}: {item.reason}")
        for label, reason in self.skipped:
            out.append(f"  OMITIDA {label}: {reason}")
        if self.completed:
            out.append("Turbina marcada como completada en Hermes.")
        elif self.complete_error:
            out.append(f"No se pudo marcar la turbina como completada: {self.complete_error}")
        else:
            out.append("La turbina NO se marcó como completada (falta subir todo sin errores).")
        return out


class _Abort(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class HermesUploader:
    def __init__(self, client: HermesClient, plan: UploadPlan, state: UploadState | None = None, *,
                 log: Log | None = None, progress: Progress | None = None,
                 cancel: threading.Event | None = None) -> None:
        self.client, self.plan = client, plan
        self.state = state if state is not None else UploadState()
        self._log: Log = log or (lambda level, text, exc=None: None)
        self._progress: Progress = progress or (lambda done, total, text: None)
        self.cancel = cancel or threading.Event()
        client.cancel = self.cancel  # siempre el de esta corrida: un Event viejo ya activado bloquearía reintentos

    # --- API pública ---

    def run(self, *, restart: Iterable[tuple[str, str]] | None = None, complete_when_ok: bool = True) -> UploadReport:
        plan, state = self.plan, self.state
        for key in restart or ():
            state.sequences.pop(key, None)
        state.completed = False
        report = UploadReport(sequences_total=len(plan.sequences) + len(plan.omitted))
        pending = [s for s in plan.sequences if not s.blocked and not self._complete(s)]
        total = sum(len(s.images) - len(state.get(s.key).done) for s in pending)
        done = 0
        self._log("info", f"Subida a Hermes: inspección {plan.inspection_id}, turbina «{plan.turbine}»; "
                          f"{len(pending)} secuencia(s) y {total} imagen(es) por enviar.")
        probed = False
        consecutive = 0
        try:
            for seq in plan.sequences:
                reason = seq.block_reason()
                if reason:
                    self._log("warning", f"{seq.label}: omitida (bloqueada). {reason}")
                    continue
                if self._complete(seq):
                    self._log("info", f"{seq.label}: ya estaba subida en esta sesión; se conserva.")
                    continue
                if self.cancel.is_set():
                    raise _Abort("cancel")
                st = state.get(seq.key)
                if not st.meta_ok:
                    if not self._send_meta(seq, st, report, first=not probed):
                        probed = True
                        continue
                    probed = True
                for path in seq.images:
                    if path.name in st.done:
                        continue
                    if self.cancel.is_set():
                        raise _Abort("cancel")
                    ok = self._send_image(seq, st, path, report)
                    done += 1
                    self._progress(done, total, f"{seq.label}: {path.name}")
                    consecutive = 0 if ok else consecutive + 1
                    if consecutive >= CONSECUTIVE_IMAGE_FAILS:
                        raise _Abort(f"{consecutive} imágenes seguidas fallaron; se detiene para no repetir el "
                                     "mismo error. Revisa el registro.")
        except _Abort as stop:
            if stop.reason == "cancel":
                report.cancelled = True
                self._log("warning", "Subida cancelada: se detuvo tras el archivo en curso. Lo ya subido se conserva.")
            else:
                report.aborted = stop.reason
                self._log("error", f"Subida detenida: {stop.reason}")
        self._finish(report, complete_when_ok)
        return report

    def complete(self, note: str | None = None) -> None:
        """Marca la turbina como completada (lanza HermesApiError si falla). Úsalo solo si el
        usuario lo decide con secuencias omitidas; `run()` ya lo hace cuando todo subió bien."""
        if note:
            self._log("warning", f"Se completa la turbina «{self.plan.turbine}» CON FALLOS por decisión del "
                                 f"usuario. Faltaba: {note}")
        self.client.complete_turbine(self.plan.inspection_id, self.plan.turbine)
        self.state.completed = True
        self._log("success", f"Turbina «{self.plan.turbine}» marcada como completada en Hermes.")

    # --- pasos ---

    def _complete(self, seq: SequencePlan) -> bool:
        st = self.state.sequences.get(seq.key)
        return bool(st and st.meta_ok and not st.failed and len(st.done) >= len(seq.images))

    def _send_meta(self, seq: SequencePlan, st: SequenceState, report: UploadReport, first: bool) -> bool:
        distance, source = seq.effective_distance()
        raw = seq.telemetry.distance_raw
        if source == "sustituida":
            self._log("warning", f"{seq.label}: distancia original {raw if raw is not None else 'sin dato'} "
                                 f"sustituida por {distance:g} m por decisión del usuario.")
        elif source == "manual":
            self._log("warning", f"{seq.label}: distancia corregida a mano a {distance:g} m (EXIF: "
                                 f"{raw if raw is not None else 'sin dato'}).")
        for warning in seq.telemetry.warnings:
            self._log("warning", f"{seq.label}: {warning}")
        payload = seq.payload()
        self._log("info", f"{seq.label}: enviando metadatos{' (sonda de turbina/inspección)' if first else ''}: "
                          + f"{payload['bladeSide']}, {payload['sequenceDirection']}, {len(payload['images'])} imágenes; primera: "
                          + json.dumps(payload["images"][0], ensure_ascii=False))
        try:
            self.client.post_sequence(self.plan.inspection_id, self.plan.turbine, seq.blade, payload, seq.side,
                                      probe=first)
        except HermesApiError as exc:
            info = exc.info
            st.error = info.message
            report.failed.append(FailedItem(seq.label, None, info.message))
            if info.scope == "run" or info.kind in NETWORK_KINDS:
                raise _Abort(info.message) from exc
            self._log("error", f"{seq.label}: no se pudieron enviar los metadatos; se omite la secuencia.")
            return False
        st.meta_ok, st.error = True, None
        st.done.clear()
        st.failed.clear()
        self._log("success", f"{seq.label}: metadatos aceptados.")
        return True

    def _send_image(self, seq: SequencePlan, st: SequenceState, path, report: UploadReport) -> bool:
        try:
            self.client.upload_image(self.plan.inspection_id, self.plan.turbine, seq.blade, seq.side, path)
        except HermesApiError as exc:
            info: ErrorInfo = exc.info
            st.failed[path.name] = info.message
            report.failed.append(FailedItem(seq.label, path.name, info.message))
            if info.scope == "run" or info.kind in NETWORK_KINDS:
                raise _Abort(info.message) from exc
            return False
        st.done.add(path.name)
        st.failed.pop(path.name, None)
        report.ok_images += 1
        self._log("info", f"{seq.label}: subida {path.name} ({len(st.done)}/{len(seq.images)}).")
        if len(st.done) == len(seq.images):
            self._log("success", f"{seq.label}: secuencia completa ({len(seq.images)} imágenes).")
        return True

    def _finish(self, report: UploadReport, complete_when_ok: bool) -> None:
        plan, state = self.plan, self.state
        report.sequences_ok = sum(1 for s in plan.sequences if self._complete(s))
        # Fallos vigentes (los de corridas anteriores que siguen sin resolverse también cuentan).
        shown = {(f.sequence, f.image) for f in report.failed}
        for seq in plan.sequences:
            st = state.sequences.get(seq.key)
            if st and st.error and not st.meta_ok and (seq.label, None) not in shown:
                report.failed.append(FailedItem(seq.label, None, st.error))
                shown.add((seq.label, None))
            for name, reason in (st.failed.items() if st else ()):
                if (seq.label, name) not in shown:
                    report.failed.append(FailedItem(seq.label, name, reason))
                    shown.add((seq.label, name))
            blocked = seq.block_reason()
            if blocked:
                report.skipped.append((seq.label, f"bloqueada: {blocked}"))
            elif not self._complete(seq) and not (st and (st.failed or st.error)):
                report.skipped.append((seq.label, "no se subió en esta corrida (subida detenida o cancelada)"))
        for label in plan.omitted:
            report.skipped.append((label, "la carpeta no tiene fotos de este lado"))
        report.all_ok = (not report.failed and not report.skipped and not report.cancelled
                         and not report.aborted and report.sequences_ok == len(plan.sequences) > 0)
        level = "success" if report.all_ok else "warning"
        self._log(level, "Resumen: " + " ".join(report.lines()[:4]))
        if report.all_ok and complete_when_ok:
            try:
                self.complete()
                report.completed = True
            except HermesApiError as exc:
                report.complete_error = exc.info.message
                self._log("error", f"No se pudo marcar la turbina como completada: {exc.info.message}")
        elif not report.all_ok:
            self._log("warning", "La turbina NO se marca como completada: no todo subió bien.")
