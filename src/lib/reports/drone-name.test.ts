import { describe, expect, it } from "vitest";
import { normalizeDroneName } from "./drone-name";

describe("normalizeDroneName", () => {
  it("colapsa espacios, recorta, pasa a minúsculas y quita el prefijo dji", () => {
    expect(normalizeDroneName(" dji  MATRICE 4e ")).toBe("matrice 4e");
    expect(normalizeDroneName("DJI Matrice 4E")).toBe("matrice 4e");
    expect(normalizeDroneName("Matrice\t4E\n")).toBe("matrice 4e");
    expect(normalizeDroneName("Mavic 3 Enterprise")).toBe("mavic 3 enterprise");
  });

  it("colapsa también \\r, \\f y \\v, y quita «dji» seguido de tabulador", () => {
    expect(normalizeDroneName("Matrice\r\r4E")).toBe("matrice 4e");
    expect(normalizeDroneName("Matrice\f\f4E")).toBe("matrice 4e");
    expect(normalizeDroneName("Matrice\v\v4E")).toBe("matrice 4e");
    expect(normalizeDroneName("dji\tMatrice 4E")).toBe("matrice 4e");
  });

  it("conserva el resto del nombre", () => {
    expect(normalizeDroneName("Matrice 350 RTK + Zenmuse H30T")).toBe("matrice 350 rtk + zenmuse h30t");
  });
});
