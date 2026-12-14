import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

describe("sharp", () => {
  it("una sola copia: los reportes y next/image cargan el mismo paquete", () => {
    // Dos copias traen dos libvips: en un mismo proceso la que carga segunda se rompe (no carga o falla al
    // procesar). Next precarga las rutas al arrancar, así que la de los reportes gana y /_next/image sirve los
    // originales sin optimizar. La versión de `sharp` en package.json debe ser la que pide `next`.
    const app = require.resolve("sharp");
    const fromNext = createRequire(require.resolve("next/package.json")).resolve("sharp");
    expect(fromNext).toBe(app);
  });
});
