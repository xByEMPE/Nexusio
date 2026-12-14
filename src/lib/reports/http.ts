import { z } from "zod";
import type { ReportFormat, ReportLanguage } from "./types";

const ReportQuerySchema = z.object({
  lang: z.enum(["es", "en"]).default("es"),
  format: z.enum(["pdf", "xlsx"]).default("pdf"),
});

/** `?lang=es|en&format=pdf|xlsx` (por defecto es y pdf); null si algún valor no es válido. */
export function parseReportQuery(params: URLSearchParams): { lang: ReportLanguage; format: ReportFormat } | null {
  const parsed = ReportQuerySchema.safeParse({
    lang: params.get("lang") ?? undefined,
    format: params.get("format") ?? undefined,
  });
  return parsed.success ? parsed.data : null;
}

/** `attachment` con `filename` ASCII de respaldo y `filename*` UTF-8 (RFC 6266 / 5987). */
export function contentDisposition(filename: string): string {
  const ascii = filename
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9._-]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Destino de «Ver imagen completa»: el visor de la inspección con el daño (y su foto) seleccionado.
 * Admin o técnico de NEXUS (los que entran a `/admin`) → `/admin`; cualquier otro (clientes, servicio) →
 * `/portal`. Los visores leen `dano` (id del daño) y `foto` (id de la captura); un daño sobre reconstrucción
 * no lleva `foto`.
 */
export function danoTarget(
  finding: { id: string; project_id: string; inspection_id: string; capture_id: string | null },
  platformRole: string | null,
): string {
  const area = platformRole === "admin" || platformRole === "technician" ? "admin" : "portal";
  const q = new URLSearchParams({ dano: finding.id });
  if (finding.capture_id) q.set("foto", finding.capture_id);
  return `/${area}/proyectos/${finding.project_id}/inspecciones/${finding.inspection_id}/visor?${q.toString()}`;
}

/** Inicio de sesión que vuelve a la ruta neutra del daño al entrar. */
export function danoLoginPath(findingId: string): string {
  return `/portal/login?next=${encodeURIComponent(`/r/dano/${findingId}`)}`;
}
