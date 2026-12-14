import type { NextRequest } from "next/server";
import { z } from "zod";
import { inspectionsEnabled } from "@/lib/inspections/flag";
import { newTraceId, traceIdFromHeader } from "@/lib/observability/ids";
import { createLogger } from "@/lib/observability/logger";
import { contentDisposition, parseReportQuery } from "@/lib/reports/http";
import { getReport, ReportBusy, ReportNotFound, reportDeps } from "@/services/reports/get-report";
import { createServiceClient, createSessionClient } from "@/services/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Peor caso de una descarga, todo en serie: carga de datos + DeepL (12 s) + descarga del guardado (15 s) + cola de
// generación (25 s) + espera del candado de otro proceso (60 s) + nueva lectura del guardado ya con el candado (15 s)
// + generación con su subida (90 s) ≈ 217 s más la carga. 300 s deja margen; como en las demás rutas largas (la
// plataforma lo recorta a su máximo).
export const maxDuration = 300;

const ParamsSchema = z.object({ inspectionId: z.uuid() });

/** Mensaje de un error de JS o de PostgREST/Storage (objetos con `message`). */
const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : typeof (e as { message?: unknown } | null)?.message === "string" ? (e as { message: string }).message : String(e);

/** Errores sin detalles ni rutas, nunca en caché. */
function fail(status: number, traceId: string, extra?: Record<string, string>): Response {
  return new Response(null, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "x-trace-id": traceId, ...extra },
  });
}

/**
 * Descarga del reporte de daños (`?lang=es|en&format=pdf|xlsx`). El permiso se pregunta con la SESIÓN
 * (`report_access`: inspección aprobada; personal NEXUS del proyecto o lector del cliente); los datos se
 * leen, generan y guardan con el cliente de servicio. Cada descarga queda en `report_downloads`.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ inspectionId: string }> }): Promise<Response> {
  const traceId = traceIdFromHeader(req.headers.get("traceparent")) ?? newTraceId();
  const log = createLogger("api.request", { traceId });
  if (!inspectionsEnabled()) return fail(404, traceId);

  const params = ParamsSchema.safeParse(await ctx.params);
  if (!params.success) return fail(404, traceId);
  const query = parseReportQuery(req.nextUrl.searchParams);
  if (!query) return fail(400, traceId);
  const { inspectionId } = params.data;
  const { lang, format } = query;

  const span = log.span("reports.download", { route: "/api/reportes/[inspectionId]", inspectionId, lang, format });
  try {
    const sb = await createSessionClient();
    if (!sb) {
      span.end({ status: 503, reason: "supabase_not_configured" }, "error");
      return fail(503, traceId);
    }
    const {
      data: { user },
    } = await sb.auth.getUser();
    if (!user) {
      span.end({ status: 401 }, "warn");
      return fail(401, traceId);
    }

    const { data: allowed, error: accessErr } = await sb.rpc("report_access", { p_inspection: inspectionId });
    if (accessErr) throw accessErr;
    if (allowed !== true) {
      span.end({ status: 404, reason: "no_access" }, "warn");
      return fail(404, traceId);
    }

    const service = createServiceClient();
    if (!service) {
      span.end({ status: 503, reason: "service_not_configured" }, "error");
      return fail(503, traceId);
    }

    const report = await getReport({ inspectionId, lang, format, userId: user.id }, reportDeps(service));

    // El registro de descargas nunca hace fallar la descarga.
    try {
      const { error } = await service.from("report_downloads").insert({
        report_id: report.reportId,
        inspection_id: inspectionId,
        project_id: report.projectId,
        user_id: user.id,
        language: lang,
        format,
        data_hash: report.dataHash,
      });
      if (error) throw error;
    } catch (e) {
      log.error("reports.download_log_failed", { inspectionId, message: messageOf(e) });
    }

    span.end({ status: 200, bytes: report.file.length });
    return new Response(new Uint8Array(report.file), {
      status: 200,
      headers: {
        "Content-Type": report.contentType,
        "Content-Length": String(report.file.length),
        "Content-Disposition": contentDisposition(report.filename),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "x-trace-id": traceId,
      },
    });
  } catch (e) {
    if (e instanceof ReportNotFound) {
      span.end({ status: 404, reason: "not_found" }, "warn");
      return fail(404, traceId);
    }
    if (e instanceof ReportBusy) {
      span.end({ status: 503, reason: "busy" }, "warn");
      return fail(503, traceId, { "Retry-After": "10" });
    }
    span.end({ status: 500, error: messageOf(e) }, "error");
    return fail(500, traceId);
  }
}
