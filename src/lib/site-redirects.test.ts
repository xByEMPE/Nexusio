import { describe, expect, it } from "vitest";
import { siteRedirects } from "./site-redirects";

describe("siteRedirects", () => {
  it("manda www al dominio principal conservando la ruta", () => {
    const www = siteRedirects("https://nexusio.com.mx/").find((r) => r.has);
    expect(www).toEqual({
      source: "/:path*",
      has: [{ type: "host", value: "www.nexusio.com.mx" }],
      destination: "https://nexusio.com.mx/:path*",
      permanent: true,
    });
  });

  it("sin regla de www si el dominio principal ya es www (evita un bucle)", () => {
    expect(siteRedirects("https://www.nexusio.com.mx").some((r) => r.has)).toBe(false);
  });

  it("manda /servicios y /en/services a la sección de servicios del inicio", () => {
    const m = Object.fromEntries(siteRedirects("https://nexusio.com.mx").map((r) => [r.source, r.destination]));
    expect(m["/servicios"]).toBe("/#servicios");
    expect(m["/en/services"]).toBe("/en#servicios");
  });

  it("todas son permanentes", () => {
    expect(siteRedirects("https://nexusio.com.mx").every((r) => r.permanent)).toBe(true);
  });
});
