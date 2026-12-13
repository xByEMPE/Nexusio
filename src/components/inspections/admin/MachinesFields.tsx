"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TextArea, TextInput } from "@/components/assessment/fields";
import { MACHINE_FIELDS as F, MACHINE_ROW_FORMAT, MACHINE_ROWS_EXAMPLE, MAX_MACHINES, parseTurbineList } from "@/lib/inspections/form";

function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-2">
      <span className="label-caps">{label}</span>
      {children}
    </label>
  );
}

/**
 * Máquinas de un «Nuevo parque» (pantalla Parques y asistente): renglones «nombre | fabricante | modelo | buje |
 * rotor | pala» con vista previa de errores, o «Usar numeración por defecto» con el número de máquinas y medidas
 * comunes. El servidor vuelve a leer todo con `readMachines`. `onReadyChange` avisa si hay algo válido que enviar.
 */
export function MachinesFields({ onReadyChange, compact = false }: { onReadyChange?: (ready: boolean) => void; compact?: boolean }) {
  const [useDefault, setUseDefault] = useState(false);
  const [rows, setRows] = useState("");
  const [count, setCount] = useState("");
  const preview = useMemo(() => parseTurbineList(useDefault ? "" : rows), [rows, useDefault]);
  const countOk = /^\d+$/.test(count) && Number(count) >= 1 && Number(count) <= MAX_MACHINES;
  const ready = useDefault ? countOk : preview.errors.length === 0 && preview.turbines.length > 0;
  useEffect(() => onReadyChange?.(ready), [ready, onReadyChange]);
  // Los campos son controlados: al limpiarse el formulario tras crear el parque, se limpian también.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const form = box.current?.closest("form");
    if (!form) return;
    const clear = () => {
      setUseDefault(false);
      setRows("");
      setCount("");
    };
    form.addEventListener("reset", clear);
    return () => form.removeEventListener("reset", clear);
  }, []);
  const grid = compact ? "grid grid-cols-2 gap-3" : "grid grid-cols-2 gap-3 sm:grid-cols-5";

  return (
    <div ref={box} className="flex flex-col gap-4">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name={F.useDefault} checked={useDefault} onChange={(e) => setUseDefault(e.target.checked)} />
        Usar numeración por defecto (WTG 01, WTG 02…)
      </label>
      {useDefault ? (
        <>
          <Labeled label="Número de máquinas">
            <TextInput name={F.count} type="number" required min={1} max={MAX_MACHINES} step={1} value={count} onChange={(e) => setCount(e.target.value)} />
          </Labeled>
          <div className={grid}>
            <Labeled label="Fabricante">
              <TextInput name={F.manufacturer} required maxLength={80} />
            </Labeled>
            <Labeled label="Modelo">
              <TextInput name={F.model} required maxLength={80} />
            </Labeled>
            <Labeled label="Buje (m)">
              <TextInput name={F.hub} inputMode="decimal" />
            </Labeled>
            <Labeled label="Rotor (m)">
              <TextInput name={F.rotor} inputMode="decimal" />
            </Labeled>
            <Labeled label="Pala (m)">
              <TextInput name={F.blade} inputMode="decimal" />
            </Labeled>
          </div>
          <p className="-mt-2 text-xs text-foreground-subtle">Se aplican a todas las máquinas. Fabricante y modelo son obligatorios; buje, rotor y pala, opcionales.</p>
        </>
      ) : (
        <>
          <p className="text-xs text-foreground-subtle">
            Una por línea: {MACHINE_ROW_FORMAT}. Buje, rotor y pala en metros y opcionales; las líneas vacías y las que
            empiezan con # se ignoran.
          </p>
          <TextArea
            name={F.rows}
            aria-label="Lista de máquinas"
            rows={8}
            required
            value={rows}
            onChange={(e) => setRows(e.target.value)}
            className="font-mono text-xs"
            placeholder={MACHINE_ROWS_EXAMPLE}
            invalid={preview.errors.length > 0}
          />
          <div aria-live="polite" className="text-xs">
            <p className={preview.errors.length ? "text-signal-critical" : "text-foreground-muted"}>
              {preview.turbines.length} {preview.turbines.length === 1 ? "máquina detectada" : "máquinas detectadas"}
              {preview.errors.length > 0 &&
                ` · ${preview.errors.length} ${preview.errors.length === 1 ? "línea con error" : "líneas con error"}`}
            </p>
            {preview.errors.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-signal-critical">
                {preview.errors.slice(0, 10).map((e) => (
                  <li key={`${e.line}-${e.message}`}>
                    Línea {e.line}: {e.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
