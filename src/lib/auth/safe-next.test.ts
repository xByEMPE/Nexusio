import { describe, expect, it } from "vitest";
import { safeNext } from "./safe-next";

describe("safeNext", () => {
  it("acepta rutas internas", () => {
    expect(safeNext("/admin/clientes", "/x")).toBe("/admin/clientes");
  });
  it.each(["//evil.com", "/\\evil.com", "\\\\evil.com", "/\tevil", "/\n/evil.com", "/\t/evil.com", "https://evil.com", "", null])(
    "rechaza %j",
    (v) => {
      expect(safeNext(v, "/x")).toBe("/x");
    },
  );
});
