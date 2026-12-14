import { describe, expect, it } from "vitest";
import { normalizeDroneName } from "./drone-name";

describe("normalizeDroneName", () => {
  it("colapsa espacios, recorta, pasa a minúsculas y quita el prefijo dji", () => {
    expect(normalizeDroneName(" dji  MATRICE 4e ")).toBe("matrice 4e");
    expect(normalizeDroneName("DJI Matrice 4E")).toBe("matrice 4e");
    expect(normalizeDroneName("Matrice\t4E\n")).toBe("matrice 4e");
    expect(normalizeDroneName("Mavic 3 Enterprise")).toBe("mavic 3 enterprise");
  });

  it("conserva el resto del nombre", () => {
    expect(normalizeDroneName("Matrice 350 RTK + Zenmuse H30T")).toBe("matrice 350 rtk + zenmuse h30t");
  });
});
