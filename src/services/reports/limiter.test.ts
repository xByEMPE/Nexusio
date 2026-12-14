import { describe, expect, it } from "vitest";
import { createLimiter, maxConcurrentFromEnv } from "./limiter";

describe("createLimiter", () => {
  it("da tantos huecos como slots; el siguiente espera a que se libere uno", async () => {
    const lim = createLimiter(2);
    const a = await lim.acquire(1000);
    const b = await lim.acquire(1000);
    expect(a).toBeTypeOf("function");
    expect(b).toBeTypeOf("function");
    let got = false;
    const c = lim.acquire(1000).then((r) => {
      got = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(got).toBe(false);
    a!();
    expect(await c).toBeTypeOf("function");
  });

  it("la espera en cola tiene un límite: pasado el plazo devuelve null y sale de la cola", async () => {
    const lim = createLimiter(1);
    const a = await lim.acquire(1000);
    const started = Date.now();
    expect(await lim.acquire(20)).toBeNull();
    expect(Date.now() - started).toBeLessThan(500);
    // El que se rindió no se queda con el hueco: al liberar, el siguiente lo toma al momento.
    a!();
    const next = await Promise.race([lim.acquire(1000), new Promise<"tarde">((r) => setTimeout(() => r("tarde"), 50))]);
    expect(next).toBeTypeOf("function");
  });

  it("liberar dos veces no regala un hueco de más", async () => {
    const lim = createLimiter(1);
    const a = await lim.acquire(1000);
    a!();
    a!();
    const b = await lim.acquire(1000);
    expect(b).toBeTypeOf("function");
    expect(await lim.acquire(20)).toBeNull();
  });

  it("los que esperan entran en orden de llegada", async () => {
    const lim = createLimiter(1);
    const first = await lim.acquire(1000);
    const order: string[] = [];
    const x = lim.acquire(1000).then((r) => (order.push("x"), r));
    const y = lim.acquire(1000).then((r) => (order.push("y"), r));
    first!();
    (await x)!();
    (await y)!();
    expect(order).toEqual(["x", "y"]);
  });
});

describe("maxConcurrentFromEnv", () => {
  it("entero >= 1; sin valor o inválido → 1", () => {
    expect(maxConcurrentFromEnv(undefined)).toBe(1);
    expect(maxConcurrentFromEnv("")).toBe(1);
    expect(maxConcurrentFromEnv("0")).toBe(1);
    expect(maxConcurrentFromEnv("-2")).toBe(1);
    expect(maxConcurrentFromEnv("1.5")).toBe(1);
    expect(maxConcurrentFromEnv("dos")).toBe(1);
    expect(maxConcurrentFromEnv("3")).toBe(3);
  });
});
