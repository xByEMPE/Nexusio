"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import type { ReportFormat, ReportLanguage } from "@/lib/reports/types";
import { filenameFromContentDisposition, reportUrl } from "./report-links";

const ERROR_GENERIC = "No se pudo generar el reporte. Intenta de nuevo.";
const ERROR_BUSY = "El reporte se está generando. Intenta de nuevo en un momento.";

/**
 * `canDownload` lo calcula el servidor en cada página (aprobada + eólica + RPC report_access);
 * si es falso no se muestra nada.
 */
export function ReportDownloadButtons({ inspectionId, canDownload }: { inspectionId: string; canDownload: boolean }) {
  const [lang, setLang] = useState<ReportLanguage>("es");
  const [busy, setBusy] = useState<ReportFormat | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!canDownload) return null;

  async function download(format: ReportFormat) {
    setBusy(format);
    setError(null);
    try {
      const res = await fetch(reportUrl(inspectionId, lang, format));
      if (res.status === 503) {
        setError(ERROR_BUSY);
        return;
      }
      if (!res.ok) {
        setError(ERROR_GENERIC);
        return;
      }
      const name = filenameFromContentDisposition(res.headers.get("Content-Disposition"), `Reporte.${format}`);
      const url = URL.createObjectURL(await res.blob());
      try {
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
      } finally {
        // Safari y Firefox pueden empezar la descarga después del click: revocar al momento la cortaría.
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    } catch {
      setError(ERROR_GENERIC);
    } finally {
      setBusy(null);
    }
  }

  const disabled = busy !== null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2">
          <span className="label-caps">Idioma</span>
          <select
            value={lang}
            onChange={(e) => setLang(e.target.value as ReportLanguage)}
            disabled={disabled}
            className="rounded-[2px] border border-border-strong bg-background-base px-2 py-1.5 text-xs text-foreground focus:border-accent-primary focus:outline-none focus:ring-1 focus:ring-accent-primary/50"
          >
            <option value="es">Español</option>
            <option value="en">English</option>
          </select>
        </label>
        <Button variant="secondary" className="px-3 py-1.5 text-xs" disabled={disabled} onClick={() => download("pdf")}>
          {busy === "pdf" ? "Generando…" : "Reporte PDF"}
        </Button>
        <Button variant="secondary" className="px-3 py-1.5 text-xs" disabled={disabled} onClick={() => download("xlsx")}>
          {busy === "xlsx" ? "Generando…" : "Reporte Excel"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-signal-critical">
          {error}
        </p>
      )}
    </div>
  );
}
