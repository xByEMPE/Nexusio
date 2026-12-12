"use client";

import { useEffect, useId, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";

type Result = { ok: true } | { ok: false; message: string };

/**
 * Botón que pide confirmación antes de llamar una acción de servidor (mismo diálogo que «Eliminar usuario»,
 * sin escribir nada). `fields` son los campos que recibe la acción.
 */
export function ConfirmAction({
  action,
  fields,
  label,
  title,
  message,
  confirmLabel,
}: {
  action: (fd: FormData) => Promise<Result>;
  fields: Record<string, string>;
  label: string;
  title: string;
  message: string;
  confirmLabel: string;
}) {
  const router = useRouter();
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, startBusy] = useTransition();

  useEffect(() => {
    if (open) ref.current?.focus();
  }, [open]);

  const close = () => {
    if (busy) return;
    setOpen(false);
    openerRef.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== "Tab") return;
    const nodes = ref.current?.querySelectorAll<HTMLElement>("button:not([disabled])");
    const first = nodes?.[0];
    const last = nodes?.[nodes.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  const run = () =>
    startBusy(async () => {
      setError(null);
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.set(k, v);
      const r = await action(fd).catch(() => null);
      if (!r) setError("Ocurrió un error inesperado. Inténtalo de nuevo.");
      else if (!r.ok) setError(r.message);
      else {
        setOpen(false);
        router.refresh();
      }
    });

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        className="px-3 py-1.5 text-xs"
        onClick={(e) => {
          openerRef.current = e.currentTarget;
          setError(null);
          setOpen(true);
        }}
      >
        {label}
      </Button>
      {open && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4">
          <div
            ref={ref}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            onKeyDown={onKeyDown}
            className="panel w-full max-w-md bg-surface-layer p-6 focus:outline-none"
          >
            <h2 id={titleId} className="text-lg font-medium">
              {title}
            </h2>
            <p className="mt-2 text-sm text-foreground-muted">{message}</p>
            {error && (
              <p role="alert" className="mt-4 text-sm text-signal-critical">
                {error}
              </p>
            )}
            <div className="mt-6 flex justify-end gap-3">
              <Button type="button" variant="ghost" onClick={close} disabled={busy}>
                Cancelar
              </Button>
              <Button type="button" variant="primary" disabled={busy} onClick={run}>
                {busy ? "Procesando…" : confirmLabel}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
