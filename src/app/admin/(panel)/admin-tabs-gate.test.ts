import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { requireStaff, createSessionClient, ...clientData } = vi.hoisted(() => ({
  requireStaff: vi.fn(),
  createSessionClient: vi.fn(),
  getClient: vi.fn(),
  getClientOverview: vi.fn(),
  getClientPilots: vi.fn(),
  getClientEquipment: vi.fn(),
}));

// notFound() de Next corta la ejecución lanzando; aquí lanza un marcador para comprobarlo.
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  usePathname: () => "/",
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/lib/auth/viewer", () => ({ requireStaff }));
vi.mock("@/lib/inspections/flag", () => ({ assertInspectionsEnabled: () => {}, inspectionsEnabled: () => true }));
vi.mock("@/services/supabase/server", () => ({ createSessionClient, createServiceClient: vi.fn() }));
vi.mock("@/lib/admin/client-data", () => clientData);
vi.mock("@/lib/admin/project-data", () => ({ getProject: vi.fn() }));

import ClientAccessPage from "./clientes/[id]/accesos/page";
import ClientEquipmentPage from "./clientes/[id]/equipos/page";
import ClientLicensesPage from "./clientes/[id]/licencias/page";
import ClientStaffPage from "./clientes/[id]/personal/page";
import ProjectLicensePage from "./proyectos/[id]/(ficha)/licencia/page";

const ID = "11111111-1111-4111-8111-111111111111";
const params = { params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) };

/** Pestañas solo de admin: el técnico recibe 404 antes de cualquier consulta. */
const ADMIN_ONLY: [string, (p: typeof params) => Promise<unknown>][] = [
  ["Cliente › Licencias", ClientLicensesPage],
  ["Cliente › Personal", ClientStaffPage],
  ["Cliente › Equipos", ClientEquipmentPage],
  ["Cliente › Accesos", ClientAccessPage],
  ["Proyecto › Licencia", ProjectLicensePage],
];

describe("pestañas solo de admin", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(ADMIN_ONLY)("%s: el técnico recibe 404 sin consultar nada", async (_name, page) => {
    requireStaff.mockResolvedValue({ user: { email: "t@nexus.test" }, platformRole: "technician", memberships: [] });
    await expect(page(params)).rejects.toThrow("NOT_FOUND");
    expect(createSessionClient).not.toHaveBeenCalled();
    for (const fn of Object.values(clientData)) expect(fn).not.toHaveBeenCalled();
  });

  it.each(ADMIN_ONLY)("%s: un id que no es UUID da 404 antes de leer la sesión", async (_name, page) => {
    await expect(page({ ...params, params: Promise.resolve({ id: "x" }) })).rejects.toThrow("NOT_FOUND");
    expect(requireStaff).not.toHaveBeenCalled();
  });
});
