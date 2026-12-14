import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const ID = "3f0c9d3e-6c0e-4a43-9d57-3a8c5a1a2b11";

const state = {
  enabled: true,
  sessionClient: true,
  user: { id: "u1" } as { id: string } | null,
  access: true as boolean | null,
  accessError: null as { message: string } | null,
};

const rpc = vi.fn(async () => ({ data: state.access, error: state.accessError }));
const insert = vi.fn(async (_row: Record<string, unknown>): Promise<{ error: { message: string } | null }> => ({ error: null }));
const serviceFrom = vi.fn(() => ({ insert }));

vi.mock("@/lib/inspections/flag", () => ({ inspectionsEnabled: () => state.enabled }));
vi.mock("@/services/supabase/server", () => ({
  createSessionClient: vi.fn(async () =>
    state.sessionClient ? { auth: { getUser: async () => ({ data: { user: state.user }, error: null }) }, rpc } : null,
  ),
  createServiceClient: vi.fn(() => ({ from: serviceFrom })),
}));
vi.mock("@/services/reports/get-report", () => {
  class ReportNotFound extends Error {}
  class ReportBusy extends Error {}
  return { getReport: vi.fn(), reportDeps: vi.fn(() => ({ fake: "deps" })), ReportNotFound, ReportBusy };
});

import { createServiceClient } from "@/services/supabase/server";
import { getReport, ReportBusy, ReportNotFound, reportDeps } from "@/services/reports/get-report";
import { GET, maxDuration } from "./route";

const call = (id: string, qs = "") =>
  GET(new NextRequest(`http://localhost/api/reportes/${id}${qs}`), { params: Promise.resolve({ inspectionId: id }) });

const REPORT = {
  file: Buffer.from("%PDF-1.7 contenido"),
  filename: "Reporte_PEÑA-45-ABC123_ES.pdf",
  contentType: "application/pdf",
  reportId: "r1",
  dataHash: "abc123ff",
  projectId: "p1",
};

beforeAll(() => {
  process.env.NEXUS_LOG_SINK = "silent";
});

beforeEach(() => {
  state.enabled = true;
  state.sessionClient = true;
  state.user = { id: "u1" };
  state.access = true;
  state.accessError = null;
  vi.clearAllMocks();
  insert.mockResolvedValue({ error: null });
  vi.mocked(getReport).mockResolvedValue(REPORT);
});

describe("GET /api/reportes/[inspectionId]", () => {
  it("maxDuration = 300 s: cola (25 s) + DeepL (12 s) + generación (90 s) o espera del candado (60 s), con la carga", () => {
    expect(maxDuration).toBe(300);
  });

  it("id que no es uuid → 404 sin consultar nada", async () => {
    const res = await call("no-es-uuid");
    expect(res.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
    expect(getReport).not.toHaveBeenCalled();
  });

  it.each(["?lang=fr", "?format=docx", "?lang=", "?lang=ES&format=pdf"])("consulta inválida %s → 400", async (qs) => {
    const res = await call(ID, qs);
    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(getReport).not.toHaveBeenCalled();
  });

  it("módulo apagado → 404", async () => {
    state.enabled = false;
    expect((await call(ID)).status).toBe(404);
  });

  it("sin sesión → 401 sin cliente de servicio ni getReport", async () => {
    state.user = null;
    const res = await call(ID);
    expect(res.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
    expect(createServiceClient).not.toHaveBeenCalled();
    expect(getReport).not.toHaveBeenCalled();
  });

  it("report_access false → 404 sin cliente de servicio ni getReport", async () => {
    state.access = false;
    const res = await call(ID);
    expect(res.status).toBe(404);
    expect(rpc).toHaveBeenCalledWith("report_access", { p_inspection: ID });
    expect(createServiceClient).not.toHaveBeenCalled();
    expect(getReport).not.toHaveBeenCalled();
  });

  it("error del RPC de acceso → 500 sin detalles", async () => {
    state.accessError = { message: "permission denied for function" };
    const res = await call(ID);
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("");
    expect(getReport).not.toHaveBeenCalled();
  });

  it("éxito: 200 con el archivo, attachment con filename*, no-store, nosniff y registro de descarga", async () => {
    const res = await call(ID, "?lang=en&format=pdf");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-length")).toBe(String(REPORT.file.length));
    expect(res.headers.get("content-disposition")).toBe(
      "attachment; filename=\"Reporte_PENA-45-ABC123_ES.pdf\"; filename*=UTF-8''Reporte_PE%C3%91A-45-ABC123_ES.pdf",
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer()).equals(REPORT.file)).toBe(true);

    expect(reportDeps).toHaveBeenCalledTimes(1);
    expect(getReport).toHaveBeenCalledWith({ inspectionId: ID, lang: "en", format: "pdf", userId: "u1" }, { fake: "deps" });
    expect(serviceFrom).toHaveBeenCalledWith("report_downloads");
    expect(insert).toHaveBeenCalledWith({
      report_id: "r1", inspection_id: ID, project_id: "p1", user_id: "u1", language: "en", format: "pdf", data_hash: "abc123ff",
    });
  });

  it("por defecto es y pdf", async () => {
    await call(ID);
    expect(getReport).toHaveBeenCalledWith({ inspectionId: ID, lang: "es", format: "pdf", userId: "u1" }, { fake: "deps" });
  });

  it("si el registro de descarga falla (error o excepción), la descarga sigue siendo 200", async () => {
    insert.mockResolvedValueOnce({ error: { message: "insert failed" } });
    expect((await call(ID)).status).toBe(200);
    insert.mockRejectedValueOnce(new Error("red caída"));
    expect((await call(ID)).status).toBe(200);
  });

  it("ReportNotFound → 404 y sin registro de descarga", async () => {
    vi.mocked(getReport).mockRejectedValueOnce(new ReportNotFound());
    const res = await call(ID);
    expect(res.status).toBe(404);
    expect(insert).not.toHaveBeenCalled();
  });

  it("ReportBusy → 503 con Retry-After", async () => {
    vi.mocked(getReport).mockRejectedValueOnce(new ReportBusy());
    const res = await call(ID);
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("10");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("cualquier otro error → 500 con cuerpo vacío (sin rutas ni detalles)", async () => {
    vi.mocked(getReport).mockRejectedValueOnce(new Error("p1/i1/reporte-es-0123456789abcdef-1a2b3c4d.pdf: storage exploded"));
    const res = await call(ID);
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(insert).not.toHaveBeenCalled();
  });
});
