/** Tiempo máximo por llamada a DeepL: el cliente nunca debe esperar más de ~30 s por el reporte. */
const TIMEOUT_MS = 10_000;

/** `status` es el HTTP de DeepL; 504 significa que no hubo respuesta (timeout o error de red). */
export class TranslatorError extends Error {
  readonly status: number;
  constructor(status: number, message?: string) {
    super(message ?? `DeepL respondió ${status}`);
    this.name = "TranslatorError";
    this.status = status;
  }
}

export interface Translator {
  translate(texts: string[], glossaryId: string | null): Promise<string[]>;
  syncGlossary(terms: { source_es: string; target_en: string }[], oldId: string | null): Promise<string>;
}

const BATCH = 50;

const clean = (s: string) => s.replace(/[\t\r\n]+/g, " ").trim();

export function createDeepL(apiKey: string, fetchImpl: typeof fetch = fetch): Translator {
  const base = apiKey.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com";
  const headers = { Authorization: `DeepL-Auth-Key ${apiKey}`, "Content-Type": "application/json" };

  async function call(path: string, method: string, body?: unknown): Promise<Response> {
    try {
      return await fetchImpl(`${base}${path}`, {
        method,
        headers,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (e) {
      throw new TranslatorError(504, `DeepL sin respuesta: ${e instanceof Error ? e.name : "error de red"}`);
    }
  }

  return {
    async translate(texts, glossaryId) {
      const out: string[] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const chunk = texts.slice(i, i + BATCH);
        const res = await call("/v2/translate", "POST", {
          text: chunk,
          source_lang: "ES",
          target_lang: "EN-US",
          ...(glossaryId ? { glossary_id: glossaryId } : {}),
        });
        if (!res.ok) throw new TranslatorError(res.status);
        const data = (await res.json()) as { translations?: { text: string }[] };
        const got = data.translations ?? [];
        if (got.length !== chunk.length) throw new TranslatorError(502, "Respuesta de DeepL incompleta");
        for (const t of got) out.push(t.text);
      }
      return out;
    },

    async syncGlossary(terms, oldId) {
      if (oldId) {
        const del = await call(`/v2/glossaries/${encodeURIComponent(oldId)}`, "DELETE");
        if (!del.ok && del.status !== 404) throw new TranslatorError(del.status);
      }
      const res = await call("/v2/glossaries", "POST", {
        name: "nexus-reportes",
        source_lang: "es",
        target_lang: "en",
        entries_format: "tsv",
        entries: terms.map((t) => `${clean(t.source_es)}\t${clean(t.target_en)}`).join("\n"),
      });
      if (!res.ok) throw new TranslatorError(res.status);
      const data = (await res.json()) as { glossary_id: string };
      return data.glossary_id;
    },
  };
}

export function deeplFromEnv(): Translator | null {
  const key = process.env.DEEPL_API_KEY?.trim();
  return key ? createDeepL(key) : null;
}
