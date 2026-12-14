"use client";

import { useState } from "react";
import { TextInput } from "@/components/assessment/fields";
import { normalizeDroneName } from "@/lib/reports/drone-name";

/** Valor del `select` para «Otro» (el modelo se escribe en el campo de texto). */
export const DRONE_MODEL_OTHER = "__other__";

const selectClass =
  "w-full rounded-[2px] border border-border-strong bg-background-base px-3.5 py-3 text-sm text-foreground focus:border-accent-primary focus:outline-none focus:ring-1 focus:ring-accent-primary/50";

/**
 * Opción del `select` y texto de «Otro» con que abre un valor guardado: la opción cuyo nombre normalizado coincide;
 * si ninguna coincide, va a «Otro».
 */
export function droneModelChoice(
  value: string | null | undefined,
  options: readonly string[],
): { select: string; other: string } {
  const v = value?.trim() ?? "";
  if (v === "") return { select: "", other: "" };
  const key = normalizeDroneName(v);
  const match = options.find((o) => normalizeDroneName(o) === key);
  return match !== undefined ? { select: match, other: "" } : { select: DRONE_MODEL_OTHER, other: v };
}

/** Valor final que se envía: el modelo elegido o, con «Otro», el texto escrito. */
export function droneModelValue(select: string, other: string): string {
  return select === DRONE_MODEL_OTHER ? other.trim() : select;
}

/**
 * Modelo de dron: lista de los drones del diccionario (Reportes → Drones) más «Otro», que abre un campo de texto. Solo el campo
 * oculto lleva `name`, con el valor final (vacío si no se elige nada).
 */
export function DroneModelField({
  name,
  defaultValue,
  options,
}: {
  name: string;
  defaultValue?: string | null;
  options: readonly string[];
}) {
  const initial = droneModelChoice(defaultValue, options);
  const [select, setSelect] = useState(initial.select);
  const [other, setOther] = useState(initial.other);

  return (
    <div className="flex flex-col gap-2">
      <select value={select} onChange={(e) => setSelect(e.target.value)} className={selectClass}>
        <option value="">Sin especificar</option>
        {options.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
        <option value={DRONE_MODEL_OTHER}>Otro</option>
      </select>
      {select === DRONE_MODEL_OTHER && (
        <TextInput
          aria-label="Otro modelo de dron"
          required
          maxLength={120}
          placeholder="Escribe el modelo"
          value={other}
          onChange={(e) => setOther(e.target.value)}
        />
      )}
      {select === DRONE_MODEL_OTHER && (
        <p className="text-xs text-foreground-subtle">
          Este dron no está en el diccionario: el reporte no mostrará su ficha técnica. Agrégalo en Reportes → Drones.
        </p>
      )}
      <input type="hidden" name={name} value={droneModelValue(select, other)} />
    </div>
  );
}
