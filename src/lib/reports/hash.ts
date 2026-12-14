import { createHash } from "node:crypto";
import { REPORT_TEMPLATE_VERSION } from "./version";
import type { ReportLanguage, ReportRaw } from "./types";

/** JSON con claves ordenadas recursivamente, sin espacios; `undefined` se omite. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

/** Minúsculas, sin acentos, espacios colapsados, sin espacios ni puntos al final. */
export function normalizeNote(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[\s.]+$/, "")
    .replace(/^\s+/, "");
}

export function noteHash(notes: string): string {
  return createHash("sha256").update(normalizeNote(notes)).digest("hex");
}

/**
 * Huella de los datos que determinan el contenido del reporte; decide si se regenera. `extra` añade otros
 * valores que el archivo muestra (p. ej. el `siteUrl` de los enlaces); sin `extra` la huella no cambia.
 */
export function reportHash(
  raw: ReportRaw,
  lang: ReportLanguage,
  untranslatedCount: number,
  extra?: Record<string, string | number | boolean | null>,
): string {
  const payload = {
    v: REPORT_TEMPLATE_VERSION,
    lang,
    raw: lang === "es" ? { ...raw, translations: {} } : raw,
    untranslatedCount: lang === "es" ? 0 : untranslatedCount,
    extra,
  };
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}
