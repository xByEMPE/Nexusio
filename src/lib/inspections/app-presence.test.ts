import { describe, expect, it } from "vitest";
import { appPresenceLabel } from "./app-presence";

const NOW = new Date("2026-12-12T12:00:00Z");
const seen = (iso: string | null, version: string | null = "4.1", device: string | null = "Pixel 7") => ({
  app_last_seen_at: iso,
  app_version: version,
  app_device: device,
});

describe("appPresenceLabel", () => {
  it("nunca entró → «Sin uso»", () => {
    expect(appPresenceLabel(seen(null), NOW)).toBe("Sin uso");
    expect(appPresenceLabel(seen(null, null, null), NOW)).toBe("Sin uso");
  });

  it("hace 2 h con versión y equipo", () => {
    expect(appPresenceLabel(seen("2026-12-12T10:00:00Z"), NOW)).toBe("Hace 2 h · v4.1 · Pixel 7");
  });

  it("sin equipo: sin separador colgando", () => {
    expect(appPresenceLabel(seen("2026-12-12T10:00:00Z", "4.1", null), NOW)).toBe("Hace 2 h · v4.1");
    expect(appPresenceLabel(seen("2026-12-12T10:00:00Z", "4.1", "  "), NOW)).toBe("Hace 2 h · v4.1");
  });

  it("sin versión: solo tiempo y equipo", () => {
    expect(appPresenceLabel(seen("2026-12-12T10:00:00Z", null, "Pixel 7"), NOW)).toBe("Hace 2 h · Pixel 7");
  });

  it("minutos, horas y días", () => {
    expect(appPresenceLabel(seen("2026-12-12T11:59:40Z", null, null), NOW)).toBe("Hace 1 min");
    expect(appPresenceLabel(seen("2026-12-12T11:35:00Z", null, null), NOW)).toBe("Hace 25 min");
    expect(appPresenceLabel(seen("2026-12-11T13:00:00Z", null, null), NOW)).toBe("Hace 23 h");
    expect(appPresenceLabel(seen("2026-12-11T11:00:00Z", null, null), NOW)).toBe("Hace 1 día");
    expect(appPresenceLabel(seen("2026-12-02T12:00:00Z", null, null), NOW)).toBe("Hace 10 días");
  });

  it("reloj del teléfono adelantado (fecha futura) → «Hace 1 min»", () => {
    expect(appPresenceLabel(seen("2026-12-12T12:30:00Z", null, null), NOW)).toBe("Hace 1 min");
  });
});

describe("appPresenceLabel: versión", () => {
  it("una versión que ya trae «v» no se duplica", () => {
    expect(appPresenceLabel(seen("2026-12-12T10:00:00Z", "v4.1", null), NOW)).toBe("Hace 2 h · v4.1");
  });
});

describe("appPresenceLabel: tope y fecha ilegible", () => {
  const now = new Date("2026-12-13T12:00:00Z");
  const at = (iso: string) => ({ app_last_seen_at: iso, app_version: null, app_device: null });
  it("de 30 a 364 días, en meses", () => {
    expect(appPresenceLabel(at("2026-11-01T12:00:00Z"), now)).toBe("Hace 1 mes");
    expect(appPresenceLabel(at("2026-08-13T12:00:00Z"), now)).toBe("Hace 4 meses");
  });
  it("desde 365 días, «Hace más de un año»", () => {
    expect(appPresenceLabel(at("2025-11-01T12:00:00Z"), now)).toBe("Hace más de un año");
  });
  it("fecha ilegible y sin versión ni equipo → «Uso sin fecha»", () => {
    expect(appPresenceLabel(at("no-es-fecha"), now)).toBe("Uso sin fecha");
  });
});
