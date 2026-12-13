"use client";

import { useState, useTransition } from "react";
import { reopenInspectionUpload } from "@/app/admin/_actions/upload-closure";
import { Button } from "@/components/ui/Button";

/** «Reabrir carga» con confirmación. */
export function ReopenUploadButton({ projectId, inspectionId, turbineName }: { projectId: string; inspectionId: string; turbineName: string }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const onClick = () => {
    if (!window.confirm(`¿Reabrir la carga de ${turbineName}? El importador volverá a ofrecerla y una nueva subida reemplazará lo cargado.`)) return;
    const fd = new FormData();
    fd.set("project_id", projectId);
    fd.set("inspection_id", inspectionId);
    start(async () => {
      try {
        const r = await reopenInspectionUpload(fd);
        setMsg(r.ok ? { ok: true, text: "Carga reabierta." } : { ok: false, text: r.message });
      } catch {
        setMsg({ ok: false, text: "Ocurrió un error inesperado. Inténtalo de nuevo." });
      }
    });
  };

  return (
    <span className="inline-flex items-center gap-2">
      <Button type="button" variant="secondary" onClick={onClick} disabled={pending} className="px-3 py-1.5 text-xs">
        {pending ? "Procesando…" : "Reabrir carga"}
      </Button>
      {msg && (
        <span role={msg.ok ? "status" : "alert"} className={msg.ok ? "text-xs text-foreground-muted" : "text-xs text-signal-critical"}>
          {msg.text}
        </span>
      )}
    </span>
  );
}
