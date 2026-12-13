import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { createSessionClient, rpc } = vi.hoisted(() => ({ createSessionClient: vi.fn(), rpc: vi.fn() }));
vi.mock("@/services/supabase/server", () => ({ createSessionClient }));

import { getClientPilots } from "./client-data";

const ORG = "11111111-1111-4111-8111-111111111111";

/** Una fila de `admin_client_pilots` (= `private.client_pilots`) con la marca de Gerente y la presencia en la app. */
const PILOT = {
  user_id: "u1",
  full_name: "Gema Gerente",
  email: "gema@cliente.test",
  is_active: true,
  is_manager: true,
  license_number: null,
  flight_seconds: 0,
  projects: [],
  app_last_seen_at: "2026-12-12T10:00:00Z",
  app_version: "4.1",
  app_device: "Pixel 7",
};

describe("getClientPilots", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createSessionClient.mockResolvedValue({ rpc });
  });

  it("acepta la marca de Gerente y la presencia en la app", async () => {
    rpc.mockResolvedValue({ data: [PILOT, { ...PILOT, user_id: "u2", is_manager: false, app_last_seen_at: null, app_version: null, app_device: null }], error: null });
    const out = await getClientPilots(ORG);
    expect(out?.map((p) => [p.is_manager, p.app_last_seen_at, p.app_version, p.app_device])).toEqual([
      [true, "2026-12-12T10:00:00Z", "4.1", "Pixel 7"],
      [false, null, null, null],
    ]);
    expect(rpc).toHaveBeenCalledWith("admin_client_pilots", { p_org: ORG });
  });

  it("sin la presencia (RPC anterior a la entrega 5) → null", async () => {
    const { app_last_seen_at: _omit, ...old } = PILOT;
    rpc.mockResolvedValue({ data: [old], error: null });
    await expect(getClientPilots(ORG)).resolves.toBeNull();
  });
});
