import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getUser: vi.fn(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
  resolveActivationDestination: vi.fn(),
}));

vi.mock("@/services/supabase/server", () => ({
  createSessionClient: async () => ({ auth: { getUser: m.getUser, updateUser: m.updateUser, signOut: m.signOut } }),
}));
vi.mock("@/app/admin/login/actions", () => ({ resolveActivationDestination: m.resolveActivationDestination }));
vi.mock("@/lib/inspections/flag", () => ({ inspectionsEnabled: () => true }));

import { setPassword } from "./actions";

const GOOD = "Clave-Segura-2026!";

beforeEach(() => {
  vi.clearAllMocks();
  m.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  m.updateUser.mockResolvedValue({ error: null });
  m.signOut.mockResolvedValue({ error: null });
  m.resolveActivationDestination.mockResolvedValue({ path: "/portal" });
});

describe("setPassword (invitación y recuperación)", () => {
  it("con sesión (también de recuperación): actualiza y devuelve el destino por rol", async () => {
    expect(await setPassword(GOOD)).toEqual({ path: "/portal" });
    expect(m.updateUser).toHaveBeenCalledWith({ password: GOOD });
  });
  it("contraseña débil: rechaza sin tocar Supabase", async () => {
    expect(await setPassword("corta")).toEqual({ error: "Mínimo 12 caracteres." });
    expect(m.updateUser).not.toHaveBeenCalled();
  });
  it("sin sesión: pide un enlace nuevo", async () => {
    m.getUser.mockResolvedValue({ data: { user: null } });
    expect(await setPassword(GOOD)).toEqual({ error: "El enlace venció. Pide uno nuevo." });
    expect(m.updateUser).not.toHaveBeenCalled();
  });
  it("perfil inactivo o sin acceso: mensaje de cuenta sin acceso y NO cambia la contraseña", async () => {
    m.resolveActivationDestination.mockResolvedValue({ error: "forbidden" });
    expect(await setPassword(GOOD)).toEqual({ error: "Esta cuenta no tiene acceso." });
    expect(m.updateUser).not.toHaveBeenCalled();
  });
  it("con acceso al portal: no cierra la sesión", async () => {
    await setPassword(GOOD);
    expect(m.signOut).not.toHaveBeenCalled();
  });
  it("cuenta solo de piloto: guarda la contraseña, cierra la sesión web y va a /auth/app-only", async () => {
    m.resolveActivationDestination.mockResolvedValue({ appOnly: true });
    expect(await setPassword(GOOD)).toEqual({ path: "/auth/app-only" });
    expect(m.updateUser).toHaveBeenCalledWith({ password: GOOD });
    expect(m.signOut).toHaveBeenCalledTimes(1);
    expect(m.updateUser.mock.invocationCallOrder[0]).toBeLessThan(m.signOut.mock.invocationCallOrder[0] ?? 0);
  });
  it("cuenta solo de piloto y error al guardar: mensaje genérico y conserva la sesión para reintentar", async () => {
    m.resolveActivationDestination.mockResolvedValue({ appOnly: true });
    m.updateUser.mockResolvedValue({ error: { message: "interno" } });
    expect(await setPassword(GOOD)).toEqual({ error: "No se pudo guardar la contraseña. Inténtalo de nuevo." });
    expect(m.signOut).not.toHaveBeenCalled();
  });
  it("error de Supabase al guardar: mensaje genérico", async () => {
    m.updateUser.mockResolvedValue({ error: { message: "interno" } });
    expect(await setPassword(GOOD)).toEqual({ error: "No se pudo guardar la contraseña. Inténtalo de nuevo." });
  });
});
