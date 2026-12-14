import { describe, expect, it, vi } from "vitest";
import { createDeepL, deeplFromEnv, TranslatorError } from "./deepl";

type Call = { url: string; init: RequestInit };

function fakeFetch(handler: (url: string, init: RequestInit, n: number) => Response) {
  const calls: Call[] = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return handler(String(url), init ?? {}, calls.length);
  });
  return { impl: impl as unknown as typeof fetch, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("createDeepL.translate", () => {
  it("envía cuerpo y cabeceras exactos", async () => {
    const f = fakeFetch(() => json({ translations: [{ text: "hello" }] }));
    const out = await createDeepL("abc:fx", f.impl).translate(["hola"], "g1");
    expect(out).toEqual(["hello"]);
    expect(f.calls[0]!.url).toBe("https://api-free.deepl.com/v2/translate");
    expect(f.calls[0]!.init.method).toBe("POST");
    expect(f.calls[0]!.init.headers).toEqual({
      Authorization: "DeepL-Auth-Key abc:fx",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(f.calls[0]!.init.body as string)).toEqual({
      text: ["hola"],
      source_lang: "ES",
      target_lang: "EN-US",
      glossary_id: "g1",
    });
  });

  it("sin glosario no envía glossary_id y con clave sin :fx usa api.deepl.com", async () => {
    const f = fakeFetch(() => json({ translations: [{ text: "x" }] }));
    await createDeepL("clave", f.impl).translate(["a"], null);
    expect(f.calls[0]!.url).toBe("https://api.deepl.com/v2/translate");
    expect(JSON.parse(f.calls[0]!.init.body as string)).not.toHaveProperty("glossary_id");
  });

  it("120 textos → 3 llamadas y orden preservado", async () => {
    const f = fakeFetch((_u, init) => {
      const texts = JSON.parse(init.body as string).text as string[];
      return json({ translations: texts.map((t) => ({ text: `EN:${t}` })) });
    });
    const input = Array.from({ length: 120 }, (_, i) => `t${i}`);
    const out = await createDeepL("k:fx", f.impl).translate(input, null);
    expect(f.calls).toHaveLength(3);
    expect(out).toEqual(input.map((t) => `EN:${t}`));
  });

  it("456 (cuota) → TranslatorError con status 456", async () => {
    const f = fakeFetch(() => new Response("quota", { status: 456 }));
    await expect(createDeepL("k:fx", f.impl).translate(["a"], null)).rejects.toMatchObject({
      name: "TranslatorError",
      status: 456,
    });
    await expect(createDeepL("k:fx", f.impl).translate(["a"], null)).rejects.toBeInstanceOf(TranslatorError);
  });

  it("cada llamada lleva AbortSignal; AbortError de fetch → TranslatorError 504", async () => {
    const f = fakeFetch(() => json({ translations: [{ text: "x" }] }));
    await createDeepL("k:fx", f.impl).translate(["a"], null);
    expect(f.calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    const aborting = (async () => { throw Object.assign(new Error("t"), { name: "AbortError" }); }) as unknown as typeof fetch;
    const d = createDeepL("k:fx", aborting);
    await expect(d.translate(["a"], null)).rejects.toMatchObject({ name: "TranslatorError", status: 504 });
    await expect(d.syncGlossary([], "v")).rejects.toMatchObject({ status: 504 });
    await expect(d.syncGlossary([], null)).rejects.toMatchObject({ status: 504 });
  });

  it("respuesta con menos traducciones que textos → error", async () => {
    const f = fakeFetch(() => json({ translations: [] }));
    await expect(createDeepL("k:fx", f.impl).translate(["a"], null)).rejects.toBeInstanceOf(TranslatorError);
  });
});

describe("createDeepL.syncGlossary", () => {
  it("borra el viejo (ignora 404) y crea con TSV correcto", async () => {
    const f = fakeFetch((url, init) => {
      if (init.method === "DELETE") return new Response("", { status: 404 });
      return json({ glossary_id: "nuevo" });
    });
    const id = await createDeepL("k:fx", f.impl).syncGlossary(
      [
        { source_es: "raíz", target_en: "root" },
        { source_es: "a\tb", target_en: "c\nd" },
      ],
      "viejo",
    );
    expect(id).toBe("nuevo");
    expect(f.calls[0]!.url).toBe("https://api-free.deepl.com/v2/glossaries/viejo");
    expect(f.calls[0]!.init.method).toBe("DELETE");
    expect(f.calls[1]!.url).toBe("https://api-free.deepl.com/v2/glossaries");
    const body = JSON.parse(f.calls[1]!.init.body as string);
    expect(body).toMatchObject({ source_lang: "es", target_lang: "en", entries_format: "tsv" });
    expect(body.entries).toBe("raíz\troot\na b\tc d");
  });

  it("sin id viejo no llama DELETE", async () => {
    const f = fakeFetch(() => json({ glossary_id: "n" }));
    await createDeepL("k:fx", f.impl).syncGlossary([{ source_es: "a", target_en: "b" }], null);
    expect(f.calls).toHaveLength(1);
  });

  it("error al borrar distinto de 404 → TranslatorError", async () => {
    const f = fakeFetch(() => new Response("", { status: 500 }));
    await expect(createDeepL("k:fx", f.impl).syncGlossary([], "v")).rejects.toMatchObject({ status: 500 });
  });
});

describe("deeplFromEnv", () => {
  it("null sin clave", () => {
    const prev = process.env.DEEPL_API_KEY;
    delete process.env.DEEPL_API_KEY;
    expect(deeplFromEnv()).toBeNull();
    process.env.DEEPL_API_KEY = "k:fx";
    expect(deeplFromEnv()).not.toBeNull();
    if (prev === undefined) delete process.env.DEEPL_API_KEY;
    else process.env.DEEPL_API_KEY = prev;
  });
});
