import { beforeEach, describe, expect, it, vi } from "vitest";

const createSessionClient = vi.fn();
vi.mock("@/services/supabase/server", () => ({ createSessionClient: () => createSessionClient() }));

import { loadDroneOptions } from "./drone-options";

const clientWith = (result: { data: { name: string }[] | null; error: { message: string; code: string } | null }) => ({
  from: () => ({ select: () => ({ limit: async () => result }) }),
});

describe("loadDroneOptions", () => {
  beforeEach(() => createSessionClient.mockReset());

  it("ordena con números naturales: 4E, 4T, 5T, 30, 30T, 300, 350, 400, Mavic", async () => {
    const names = ["Mavic 3T", "Matrice 400 + Zenmuse P1", "Matrice 30T", "Matrice 5T", "Matrice 350 RTK + Zenmuse P1",
      "Matrice 4T", "Matrice 300 RTK + Zenmuse P1", "Matrice 30", "Matrice 4E", "Mavic 3E"];
    createSessionClient.mockResolvedValue(clientWith({ data: names.map((name) => ({ name })), error: null }));
    expect(await loadDroneOptions()).toEqual(["Matrice 4E", "Matrice 4T", "Matrice 5T", "Matrice 30", "Matrice 30T",
      "Matrice 300 RTK + Zenmuse P1", "Matrice 350 RTK + Zenmuse P1", "Matrice 400 + Zenmuse P1", "Mavic 3E", "Mavic 3T"]);
  });

  it("devuelve [] sin cliente o con error", async () => {
    createSessionClient.mockResolvedValue(null);
    expect(await loadDroneOptions()).toEqual([]);
    createSessionClient.mockResolvedValue(clientWith({ data: null, error: { message: "boom", code: "X" } }));
    expect(await loadDroneOptions()).toEqual([]);
  });
});
