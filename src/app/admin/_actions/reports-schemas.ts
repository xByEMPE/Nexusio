import { z } from "zod";

/** Texto de diccionario: 1–300 caracteres tras recortar, sin tabuladores ni saltos de línea. */
const glossaryText = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((s) => !/[\t\r\n]/.test(s));

export const GlossaryEntrySchema = z.object({
  id: z.uuid().optional(),
  source_es: glossaryText,
  target_en: glossaryText,
  kind: z.enum(["term", "phrase"]),
});

/** Texto opcional: recortado; vacío o ausente → null. */
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const DroneModelSchema = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(100),
  manufacturer: optText(200),
  sensor: optText(200),
  resolution_mp: z.number().positive().finite().nullish().transform((v) => v ?? null),
  aperture: optText(200),
  shutter: optText(200),
  focal: optText(200),
  notes_es: optText(1000),
  notes_en: optText(1000),
});

/** Comentario traducido: es texto libre (no una entrada de glosario), admite saltos de línea. */
export const ManualTranslationSchema = z.object({
  findingId: z.uuid(),
  text: z.string().trim().min(1).max(2000),
  addToDictionary: z.boolean(),
});

/** El comentario recortado si cabe en el diccionario (1–300, una sola línea); si no, null. */
export function dictionaryPhrase(notes: string): string | null {
  const t = notes.trim();
  return t.length >= 1 && t.length <= 300 && !/[\t\r\n]/.test(t) ? t : null;
}
