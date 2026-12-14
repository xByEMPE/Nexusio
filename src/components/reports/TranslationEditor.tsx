"use client";

import { useState, useTransition } from "react";
import { saveManualTranslation, type ReportActionResult } from "@/app/admin/_actions/reports";
import { Button } from "@/components/ui/Button";

/** Edita la traducción al inglés de un comentario de daño (queda como manual). */
export function TranslationEditor({ findingId, initialText }: { findingId: string; initialText: string }) {
  const [text, setText] = useState(initialText);
  const [addToDictionary, setAdd] = useState(false);
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ReportActionResult | null>(null);

  const submit = () =>
    start(async () => {
      let r: ReportActionResult;
      try {
        r = await saveManualTranslation({ findingId, text, addToDictionary });
      } catch {
        r = { ok: false, message: "Ocurrió un error inesperado. Inténtalo de nuevo." };
      }
      setResult(r);
    });

  return (
    <div className="flex flex-col gap-2">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={2000}
        rows={2}
        aria-label="Traducción al inglés"
        className="w-full rounded-[2px] border border-border-strong bg-background-base px-3 py-2 text-sm text-foreground focus:border-accent-primary focus:outline-none focus:ring-1 focus:ring-accent-primary/50"
      />
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs text-foreground-muted">
          <input type="checkbox" checked={addToDictionary} onChange={(e) => setAdd(e.target.checked)} />
          Agregar al diccionario
        </label>
        <Button type="button" variant="secondary" disabled={pending || text.trim() === ""} onClick={submit} className="px-3 py-1.5 text-xs">
          {pending ? "Guardando…" : "Guardar traducción"}
        </Button>
        {result && (
          <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-xs text-foreground-muted" : "text-xs text-signal-critical"}>
            {result.ok ? (result.message ?? "Traducción guardada.") : result.message}
          </p>
        )}
      </div>
    </div>
  );
}
