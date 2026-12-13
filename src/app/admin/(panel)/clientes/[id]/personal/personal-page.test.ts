import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("server-only", () => ({}));

const { requireStaff, getClient, getClientPilots } = vi.hoisted(() => ({
  requireStaff: vi.fn(),
  getClient: vi.fn(),
  getClientPilots: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  usePathname: () => "/",
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/lib/auth/viewer", () => ({ requireStaff }));
vi.mock("@/lib/inspections/flag", () => ({ assertInspectionsEnabled: () => {} }));
vi.mock("@/lib/admin/client-data", () => ({ getClient, getClientPilots }));
vi.mock("@/app/admin/_actions/pilots", () => ({ setPilotLicenseNumber: vi.fn() }));
vi.mock("@/app/admin/_actions/users", () => ({ inviteUser: vi.fn(), removeMembership: vi.fn(), setUserActive: vi.fn(), deleteUser: vi.fn(), resendAccess: vi.fn() }));

import ClientStaffPage from "./page";

const ID = "11111111-1111-4111-8111-111111111111";
const params = { params: Promise.resolve({ id: ID }) };
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const pilot = (over: Record<string, unknown>) => ({
  user_id: "u1",
  full_name: "Ana Piloto",
  email: "ana@c.test",
  is_active: true,
  is_manager: false,
  license_number: null,
  flight_seconds: 0,
  projects: [],
  app_last_seen_at: null,
  app_version: null,
  app_device: null,
  ...over,
});

describe("Cliente › Personal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T12:00:00Z"));
    requireStaff.mockResolvedValue({ user: { id: "admin", email: "a@nexus.test" }, platformRole: "admin", memberships: [] });
    getClient.mockResolvedValue({ status: "ok", data: { id: ID, name: "Eólica Sur", slug: "eolica-sur", service_mode: "full_platform" } });
  });

  afterEach(() => vi.useRealTimers());

  it("columna App: último uso con versión y equipo, o «Sin uso»; «Gerente» en el que también vuela", async () => {
    getClientPilots.mockResolvedValue([
      pilot({ app_last_seen_at: "2026-12-12T10:00:00Z", app_version: "4.1", app_device: "Pixel 7" }),
      pilot({ user_id: "u2", full_name: "Gema Gerente", email: "gema@c.test", is_manager: true }),
    ]);
    const t = text(renderToStaticMarkup(await ClientStaffPage(params)));
    expect(t).toContain("App: Hace 2 h · v4.1 · Pixel 7");
    expect(t).toContain("App: Sin uso");
    expect(t).toMatch(/Gema Gerente Gerente/);
    expect(t).not.toMatch(/Ana Piloto Gerente/);
    // Al Gerente no se le quita del cliente desde Personal (perdería el portal): se gestiona en Accesos.
    expect(t.match(/Quitar del cliente/g)?.length).toBe(1);
    expect(t).toContain("«También vuela» se cambia en Accesos");
  });
});
