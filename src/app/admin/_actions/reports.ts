"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { adminRoutes } from "@/lib/admin/routes";
import { dbErrorMessage, fail, requireStaffAction } from "@/lib/inspections/admin-action";
import { noteHash } from "@/lib/reports/hash";
import { createSessionClient } from "@/services/supabase/server";
import { dictionaryPhrase, DroneModelSchema, GlossaryEntrySchema, ManualTranslationSchema } from "./reports-schemas";

/** Éxito con aviso opcional (el formulario lo muestra en lugar del mensaje por defecto). */
export type ReportActionResult = { ok: true; message?: string } | { ok: false; message: string };

const NO_SERVICE = "El servicio no está configurado.";
const DUP_GLOSSARY = "Ya existe una entrada con ese texto.";
const DUP_DRONE = "Ya existe un dron con ese nombre (sin contar mayúsculas, espacios ni el prefijo DJI).";
const DUP_PHRASE_OTHER = "El diccionario ya tenía esa frase con otra traducción; no se cambió.";

/** Comodines de LIKE escapados: `ilike` compara el texto literal, solo sin distinguir mayúsculas. */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");

// Todo va con el cliente de sesión: la RLS limita a personal NEXUS (y, en traducciones, a los daños que ve).

export async function saveGlossaryEntry(input: {
  id?: string;
  source_es: string;
  target_en: string;
  kind: string;
}): Promise<ReportActionResult> {
  const gate = await requireStaffAction();
  if ("error" in gate) return gate.error;
  const parsed = GlossaryEntrySchema.safeParse(input);
  if (!parsed.success) {
    return fail("Revisa los textos: 1–300 caracteres, sin tabuladores ni saltos de línea, y el tipo (término o frase).");
  }
  const { id, ...row } = parsed.data;
  const sb = await createSessionClient();
  if (!sb) return fail(NO_SERVICE);
  if (id) {
    const { data, error } = await sb.from("translation_glossary").update(row).eq("id", id).select("id");
    if (error) return fail(error.code === "23505" ? DUP_GLOSSARY : dbErrorMessage(error, "No se pudo guardar la entrada."));
    if (!data?.length) return fail("No se encontró la entrada.");
  } else {
    const { error } = await sb.from("translation_glossary").insert(row);
    if (error) return fail(error.code === "23505" ? DUP_GLOSSARY : dbErrorMessage(error, "No se pudo guardar la entrada."));
  }
  revalidatePath(adminRoutes.reportsGlossary);
  return { ok: true };
}

export async function deleteGlossaryEntry(id: string): Promise<ReportActionResult> {
  const gate = await requireStaffAction();
  if ("error" in gate) return gate.error;
  if (!z.uuid().safeParse(id).success) return fail("Entrada no válida.");
  const sb = await createSessionClient();
  if (!sb) return fail(NO_SERVICE);
  const { data, error } = await sb.from("translation_glossary").delete().eq("id", id).select("id");
  if (error) return fail(dbErrorMessage(error, "No se pudo eliminar la entrada."));
  if (!data?.length) return fail("No se encontró la entrada.");
  revalidatePath(adminRoutes.reportsGlossary);
  return { ok: true };
}

export async function saveDroneModel(input: {
  id?: string;
  name: string;
  manufacturer?: string | null;
  sensor?: string | null;
  resolution_mp?: number | null;
  aperture?: string | null;
  shutter?: string | null;
  focal?: string | null;
  notes_es?: string | null;
  notes_en?: string | null;
}): Promise<ReportActionResult> {
  const gate = await requireStaffAction();
  if ("error" in gate) return gate.error;
  const parsed = DroneModelSchema.safeParse(input);
  if (!parsed.success) return fail("Revisa el nombre (1–100 caracteres) y que la resolución sea un número positivo.");
  const { id, ...row } = parsed.data;
  const sb = await createSessionClient();
  if (!sb) return fail(NO_SERVICE);
  if (id) {
    const { data, error } = await sb.from("drone_models").update(row).eq("id", id).select("id");
    if (error) return fail(error.code === "23505" ? DUP_DRONE : dbErrorMessage(error, "No se pudo guardar el dron."));
    if (!data?.length) return fail("No se encontró el dron.");
  } else {
    const { error } = await sb.from("drone_models").insert(row);
    if (error) return fail(error.code === "23505" ? DUP_DRONE : dbErrorMessage(error, "No se pudo guardar el dron."));
  }
  revalidatePath(adminRoutes.reportsDrones);
  return { ok: true };
}

export async function deleteDroneModel(id: string): Promise<ReportActionResult> {
  const gate = await requireStaffAction();
  if ("error" in gate) return gate.error;
  if (!z.uuid().safeParse(id).success) return fail("Dron no válido.");
  const sb = await createSessionClient();
  if (!sb) return fail(NO_SERVICE);
  const { data, error } = await sb.from("drone_models").delete().eq("id", id).select("id");
  if (error) return fail(dbErrorMessage(error, "No se pudo eliminar el dron."));
  if (!data?.length) return fail("No se encontró el dron.");
  revalidatePath(adminRoutes.reportsDrones);
  return { ok: true };
}

/**
 * Guarda la traducción al inglés del comentario de un daño CONFIRMADO (los únicos que salen en el reporte) como
 * `manual`, con la huella del comentario actual (el reporte la toma como vigente mientras el comentario no cambie).
 * Con `addToDictionary` agrega el comentario como frase; si la frase ya estaba no se toca (con otra traducción,
 * se avisa) y un comentario que no cabe en el diccionario solo genera un aviso.
 */
export async function saveManualTranslation(input: {
  findingId: string;
  text: string;
  addToDictionary: boolean;
}): Promise<ReportActionResult> {
  const gate = await requireStaffAction();
  if ("error" in gate) return gate.error;
  const parsed = ManualTranslationSchema.safeParse(input);
  if (!parsed.success) return fail("La traducción debe tener entre 1 y 2000 caracteres.");
  const { findingId, text, addToDictionary } = parsed.data;
  const sb = await createSessionClient();
  if (!sb) return fail(NO_SERVICE);

  const { data: finding, error: readError } = await sb
    .from("findings")
    .select("notes, status, inspection_id, project_id")
    .eq("id", findingId)
    .eq("status", "confirmed")
    .maybeSingle();
  if (readError) return fail(dbErrorMessage(readError, "No se pudo leer el daño."));
  if (!finding) return fail("No se encontró el daño confirmado (solo los confirmados salen en el reporte).");
  const notes = finding.notes?.trim() ?? "";
  if (!notes) return fail("El daño no tiene comentario que traducir.");

  const { error } = await sb.from("finding_translations").upsert(
    {
      finding_id: findingId,
      language: "en",
      origin: "manual",
      source_hash: noteHash(notes),
      text,
      updated_by: gate.viewer.user.id,
    },
    { onConflict: "finding_id,language" },
  );
  if (error) return fail(dbErrorMessage(error, "No se pudo guardar la traducción."));

  let notice: string | undefined;
  if (addToDictionary) {
    const phrase = dictionaryPhrase(notes);
    const target = dictionaryTarget(text);
    if (!phrase || target.length > 300) {
      notice = "Traducción guardada, pero no se agregó al diccionario (el texto tiene saltos de línea o más de 300 caracteres).";
    } else {
      const { error: dictError } = await sb.from("translation_glossary").insert({ source_es: phrase, target_en: target, kind: "phrase" });
      if (dictError?.code === "23505") {
        // Ya estaba (único por tipo y minúsculas): no se reemplaza; si su traducción es otra, se avisa.
        const { data: existing } = await sb
          .from("translation_glossary")
          .select("target_en")
          .eq("kind", "phrase")
          .ilike("source_es", escapeLike(phrase))
          .limit(1)
          .maybeSingle();
        if (existing && existing.target_en !== target) notice = DUP_PHRASE_OTHER;
      } else if (dictError) {
        notice = "Traducción guardada, pero no se pudo agregar al diccionario.";
      }
    }
    revalidatePath(adminRoutes.reportsGlossary);
  }
  revalidatePath(adminRoutes.inspection(finding.project_id, finding.inspection_id));
  revalidatePath(adminRoutes.reportsTranslations);
  return notice ? { ok: true, message: notice } : { ok: true };
}

/** El diccionario no admite saltos de línea ni más de 300: se normalizan espacios (el texto manual sí los permite). */
function dictionaryTarget(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
