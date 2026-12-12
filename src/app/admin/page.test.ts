import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { getViewer, isAdminEmail, inspectionsEnabled } = vi.hoisted(() => ({
  getViewer: vi.fn(),
  isAdminEmail: vi.fn(),
  inspectionsEnabled: vi.fn(),
}));

// redirect() de Next corta la ejecución lanzando; aquí lanza el destino para poder comprobarlo.
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("@/lib/admin-auth", () => ({ isAdminEmail }));
vi.mock("@/lib/inspections/flag", () => ({ inspectionsEnabled }));
vi.mock("@/lib/auth/viewer", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/viewer")>("@/lib/auth/viewer");
  return { ...actual, getViewer };
});

import AdminIndexPage from "./page";

const run = (estado?: string | string[]) => AdminIndexPage({ searchParams: Promise.resolve({ estado }) });
const viewer = (platformRole: "admin" | "technician" | "service" | null, email = "x@nexus.test") => ({
  user: { email },
  platformRole,
  memberships: [],
});

describe("/admin (distribuidor)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inspectionsEnabled.mockReturnValue(true);
    isAdminEmail.mockReturnValue(false);
  });

  it("enlace viejo ?estado=… va al filtro de Solicitudes sin leer la sesión", async () => {
    await expect(run("new")).rejects.toThrow("REDIRECT:/admin/solicitudes?estado=new");
    await expect(run(["a b", "x"])).rejects.toThrow("REDIRECT:/admin/solicitudes?estado=a%20b");
    expect(getViewer).not.toHaveBeenCalled();
  });

  it("sin sesión vuelve al login", async () => {
    getViewer.mockResolvedValue(null);
    await expect(run()).rejects.toThrow("REDIRECT:/admin/login");
  });

  it("admin va a Clientes y técnico a Proyectos", async () => {
    getViewer.mockResolvedValue(viewer("admin"));
    await expect(run()).rejects.toThrow("REDIRECT:/admin/clientes");
    getViewer.mockResolvedValue(viewer("technician"));
    await expect(run()).rejects.toThrow("REDIRECT:/admin/proyectos");
  });

  it("solo ADMIN_EMAILS va a Solicitudes", async () => {
    getViewer.mockResolvedValue(viewer(null, "ops@nexus.test"));
    isAdminEmail.mockReturnValue(true);
    await expect(run()).rejects.toThrow("REDIRECT:/admin/solicitudes");
  });

  it("con inspecciones apagadas el personal con correo autorizado va a Solicitudes", async () => {
    inspectionsEnabled.mockReturnValue(false);
    getViewer.mockResolvedValue(viewer("admin", "ops@nexus.test"));
    isAdminEmail.mockReturnValue(true);
    await expect(run()).rejects.toThrow("REDIRECT:/admin/solicitudes");
  });

  it("cualquier otra cuenta vuelve al login con error", async () => {
    getViewer.mockResolvedValue(viewer("service"));
    await expect(run()).rejects.toThrow("REDIRECT:/admin/login?error=forbidden");
    inspectionsEnabled.mockReturnValue(false);
    getViewer.mockResolvedValue(viewer("technician"));
    await expect(run()).rejects.toThrow("REDIRECT:/admin/login?error=forbidden");
  });
});
