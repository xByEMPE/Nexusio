import { z } from "zod";
import { noteHash } from "./hash";

export type TranslationState = {
  /** fresh: traducción vigente; stale: guardada para otro comentario (desactualizada); missing: sin traducir. */
  kind: "fresh" | "stale" | "missing";
  /** Texto y origen de la traducción vigente (null si no la hay). */
  text: string | null;
  origin: string | null;
};

/**
 * Estado de la traducción al inglés de un comentario: vigente si su `source_hash` es la huella del comentario actual
 * (`noteHash` normaliza acentos, mayúsculas, espacios y el punto final), desactualizada si es de otro comentario.
 */
export function translationState(
  notes: string,
  t: { source_hash: string; text: string; origin: string } | undefined,
): TranslationState {
  if (!t) return { kind: "missing", text: null, origin: null };
  if (t.source_hash === noteHash(notes)) return { kind: "fresh", text: t.text, origin: t.origin };
  return { kind: "stale", text: null, origin: null };
}

export type TranslationFilters = {
  projectId?: string;
  /** Solo con un proyecto elegido. */
  inspectionId?: string;
  status: "pending" | "all";
  page: number;
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
const uuid = (v: string | undefined) => (v && z.uuid().safeParse(v).success ? v : undefined);

/**
 * Filtros de la página de traducciones desde la URL (`?proyecto=&inspeccion=&estado=pendientes|todas&pagina=`).
 * Un valor inválido vale lo de por defecto: sin filtro, «pendientes», página 1.
 */
export function parseTranslationFilters(sp: Record<string, string | string[] | undefined>): TranslationFilters {
  const projectId = uuid(first(sp.proyecto));
  const n = Number(first(sp.pagina));
  return {
    projectId,
    inspectionId: projectId ? uuid(first(sp.inspeccion)) : undefined,
    status: first(sp.estado) === "todas" ? "all" : "pending",
    page: Number.isInteger(n) && n >= 1 && n <= 100000 ? n : 1,
  };
}
