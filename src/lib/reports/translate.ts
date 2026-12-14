import { noteHash, normalizeNote } from "./hash";

type Phrase = { source_es: string; target_en: string };

/** Traducción del diccionario si la nota (normalizada) es igual a una frase. */
export function matchPhrase(notes: string, phrases: Phrase[]): string | null {
  const key = normalizeNote(notes);
  if (!key) return null;
  for (const p of phrases) if (normalizeNote(p.source_es) === key) return p.target_en;
  return null;
}

export function planTranslations(
  findings: { id: string; notes: string | null }[],
  current: Record<string, { sourceHash: string }>,
  phrases: Phrase[],
): { fromDictionary: { id: string; text: string }[]; toMachine: { id: string; text: string }[] } {
  const fromDictionary: { id: string; text: string }[] = [];
  const toMachine: { id: string; text: string }[] = [];
  for (const f of findings) {
    const notes = f.notes?.trim();
    if (!notes) continue;
    if (current[f.id]?.sourceHash === noteHash(notes)) continue;
    const hit = matchPhrase(notes, phrases);
    if (hit !== null) fromDictionary.push({ id: f.id, text: hit });
    else toMachine.push({ id: f.id, text: notes });
  }
  return { fromDictionary, toMachine };
}
