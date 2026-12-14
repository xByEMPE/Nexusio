"use client";

import { useState, useTransition, type FormEvent } from "react";
import {
  deleteDroneModel,
  deleteGlossaryEntry,
  saveDroneModel,
  saveGlossaryEntry,
  type ReportActionResult,
} from "@/app/admin/_actions/reports";
import { Button } from "@/components/ui/Button";

const FIELD =
  "w-full rounded-[2px] border border-border-strong bg-background-base px-3 py-2 text-sm text-foreground focus:border-accent-primary focus:outline-none focus:ring-1 focus:ring-accent-primary/50";

function useRun() {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ReportActionResult | null>(null);
  const run = (fn: () => Promise<ReportActionResult>, onOk?: () => void) =>
    start(async () => {
      let r: ReportActionResult;
      try {
        r = await fn();
      } catch {
        r = { ok: false, message: "Ocurrió un error inesperado. Inténtalo de nuevo." };
      }
      setResult(r);
      if (r.ok) onOk?.();
    });
  return { pending, result, run };
}

function Result({ result }: { result: ReportActionResult | null }) {
  if (!result) return null;
  return (
    <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-xs text-foreground-muted" : "text-xs text-signal-critical"}>
      {result.ok ? (result.message ?? "Guardado.") : result.message}
    </p>
  );
}

function str(fd: FormData, k: string) {
  return String(fd.get(k) ?? "");
}

export type GlossaryEntryRow = { id: string; source_es: string; target_en: string; kind: "term" | "phrase" };

/** Alta (sin `entry`) o edición/baja de una entrada del diccionario. */
export function GlossaryForm({ entry }: { entry?: GlossaryEntryRow }) {
  const { pending, result, run } = useRun();
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    run(
      () => saveGlossaryEntry({ id: entry?.id, source_es: str(fd, "source_es"), target_en: str(fd, "target_en"), kind: str(fd, "kind") }),
      () => {
        if (!entry) form.reset();
      },
    );
  };
  return (
    <form onSubmit={onSubmit} className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_8rem_auto]">
      <label className="flex flex-col gap-1">
        <span className="label-caps">Español</span>
        <input name="source_es" defaultValue={entry?.source_es} required maxLength={300} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="label-caps">Inglés</span>
        <input name="target_en" defaultValue={entry?.target_en} required maxLength={300} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="label-caps">Tipo</span>
        <select name="kind" defaultValue={entry?.kind ?? "term"} className={FIELD}>
          <option value="term">Término</option>
          <option value="phrase">Frase</option>
        </select>
      </label>
      <div className="flex items-center gap-2">
        <Button type="submit" variant={entry ? "secondary" : "primary"} disabled={pending} className="px-3 py-2 text-xs">
          {entry ? "Guardar" : "Agregar"}
        </Button>
        {entry && (
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            className="py-2 text-xs"
            onClick={() => {
              if (window.confirm(`¿Eliminar «${entry.source_es}» del diccionario?`)) run(() => deleteGlossaryEntry(entry.id));
            }}
          >
            Eliminar
          </Button>
        )}
      </div>
      <div className="sm:col-span-4">
        <Result result={result} />
      </div>
    </form>
  );
}

export type DroneRow = {
  id: string;
  name: string;
  manufacturer: string | null;
  sensor: string | null;
  resolution_mp: number | null;
  aperture: string | null;
  shutter: string | null;
  focal: string | null;
  notes_es: string | null;
  notes_en: string | null;
};

const DRONE_TEXT_FIELDS = [
  ["manufacturer", "Fabricante"],
  ["sensor", "Sensor"],
  ["aperture", "Apertura"],
  ["shutter", "Obturador"],
  ["focal", "Focal"],
  ["notes_es", "Notas (español)"],
  ["notes_en", "Notas (inglés)"],
] as const;

/** Alta (sin `drone`) o edición/baja de un modelo de dron. */
export function DroneForm({ drone }: { drone?: DroneRow }) {
  const { pending, result, run } = useRun();
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const mpRaw = str(fd, "resolution_mp").trim().replace(",", ".");
    run(
      () =>
        saveDroneModel({
          id: drone?.id,
          name: str(fd, "name"),
          resolution_mp: mpRaw === "" ? null : Number(mpRaw),
          manufacturer: str(fd, "manufacturer"),
          sensor: str(fd, "sensor"),
          aperture: str(fd, "aperture"),
          shutter: str(fd, "shutter"),
          focal: str(fd, "focal"),
          notes_es: str(fd, "notes_es"),
          notes_en: str(fd, "notes_en"),
        }),
      () => {
        if (!drone) form.reset();
      },
    );
  };
  return (
    <form onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-3">
      <label className="flex flex-col gap-1">
        <span className="label-caps">Nombre</span>
        <input name="name" defaultValue={drone?.name} required maxLength={100} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="label-caps">Resolución (MP)</span>
        <input name="resolution_mp" inputMode="decimal" defaultValue={drone?.resolution_mp ?? ""} className={FIELD} />
      </label>
      {DRONE_TEXT_FIELDS.map(([k, label]) => (
        <label key={k} className="flex flex-col gap-1">
          <span className="label-caps">{label}</span>
          <input name={k} defaultValue={drone?.[k] ?? ""} maxLength={k.startsWith("notes") ? 1000 : 200} className={FIELD} />
        </label>
      ))}
      <div className="flex items-center gap-2 sm:col-span-3">
        <Button type="submit" variant={drone ? "secondary" : "primary"} disabled={pending} className="px-3 py-2 text-xs">
          {drone ? "Guardar" : "Agregar dron"}
        </Button>
        {drone && (
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            className="py-2 text-xs"
            onClick={() => {
              if (window.confirm(`¿Eliminar el dron «${drone.name}»?`)) run(() => deleteDroneModel(drone.id));
            }}
          >
            Eliminar
          </Button>
        )}
        <Result result={result} />
      </div>
    </form>
  );
}
