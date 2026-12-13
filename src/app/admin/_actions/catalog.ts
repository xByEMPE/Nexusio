"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AssetInputSchema, SiteInputSchema } from "@/contracts/inspections-admin";
import { adminRoutes } from "@/lib/admin/routes";
import { dbErrorMessage, fail, requireAdminAction, type ActionResult } from "@/lib/inspections/admin-action";
import { ASSET_HAS_INSPECTIONS } from "@/lib/inspections/asset-messages";
import { catalogOrgSlug } from "@/lib/inspections/catalog";
import { optNum, optStr, readMachines } from "@/lib/inspections/form";
import { machineCapErrorMessage } from "@/lib/inspections/license-rules";
import { insertMachines } from "@/lib/inspections/machines";
import { latestInspectionPositions } from "@/lib/inspections/map";
import { createSessionClient } from "@/services/supabase/server";

function revalidateCatalog(siteId?: string) {
  revalidatePath(adminRoutes.parks);
  if (siteId) revalidatePath(adminRoutes.park(siteId));
}

const DUP_SITE = "Ya existe un parque con ese nombre.";
const DUP_ASSET = "Ya existe un activo con ese nombre en el sitio.";

/**
 * Crea o edita un parque (solo admin). Uno nuevo siempre se crea en la organización del catálogo NEXUS (se ignora
 * cualquier `organization_id` enviado), es parque eólico y llega con sus máquinas: renglones o numeración por defecto,
 * leídos con el mismo lector que el asistente; un error no escribe nada. Editar no cambia la organización del parque.
 */
export async function upsertSite(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const id = optStr(fd, "id");
  if (id && !z.uuid().safeParse(id).success) return fail("Sitio no válido.");
  const parsed = SiteInputSchema.safeParse({
    kind: id ? optStr(fd, "kind") : "wind_farm",
    name: optStr(fd, "name"),
    state: optStr(fd, "state"),
    city: optStr(fd, "city"),
    lat: optNum(fd, "lat"),
    lon: optNum(fd, "lon"),
  });
  if (!parsed.success) return fail("Revisa el tipo, el nombre (2–120 caracteres), el estado, el municipio y las coordenadas.");
  const row = {
    ...parsed.data,
    state: parsed.data.state ?? null,
    city: parsed.data.city ?? null,
    lat: parsed.data.lat ?? null,
    lon: parsed.data.lon ?? null,
  };
  const machines = id ? null : readMachines(fd);
  if (machines && !machines.ok) return fail(machines.message);

  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  if (id) {
    const { data, error } = await sb.from("sites").update(row).eq("id", id).select("id");
    if (error) return fail(error.code === "23505" ? DUP_SITE : dbErrorMessage(error, "No se pudo guardar el sitio."));
    if (!data?.length) return fail("No se encontró el sitio.");
    revalidateCatalog(id);
    return { ok: true };
  }

  const { data: catOrg } = await sb.from("organizations").select("id").eq("slug", catalogOrgSlug()).maybeSingle();
  if (!catOrg) return fail("El catálogo de parques no está disponible.");
  const { data: site, error } = await sb.from("sites").insert({ ...row, organization_id: catOrg.id }).select("id").single();
  if (error || !site) return fail(error?.code === "23505" ? DUP_SITE : dbErrorMessage(error, "No se pudo crear el sitio."));
  const made = await insertMachines(sb, catOrg.id, site.id, machines?.ok ? machines.machines : []);
  if (!made.ok) {
    // Sin máquinas el parque queda a medias: se deshace (las especificaciones caen en cascada con sus máquinas).
    let undone = true;
    if (made.created.length > 0) {
      const { error: delAssets } = await sb.from("assets").delete().in("id", made.created.map((a) => a.id));
      if (delAssets) undone = false;
    }
    const { error: delSite } = await sb.from("sites").delete().eq("id", site.id);
    if (delSite) undone = false;
    if (!undone) {
      return fail(`No se pudieron crear las máquinas y el parque «${row.name}» quedó sin ellas en el catálogo; edítalo para agregarlas o pide que se borre.`);
    }
    const what = made.created.length > 0 ? "fallaron las especificaciones de las máquinas" : "no se pudieron crear sus máquinas";
    return fail(`No se pudo crear el parque: ${what}. No quedó nada guardado; vuelve a intentar.`);
  }
  revalidateCatalog();
  return { ok: true };
}

export async function upsertAsset(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const turbine = {
    manufacturer: optStr(fd, "manufacturer"),
    model: optStr(fd, "model"),
    blade_length_m: optNum(fd, "blade_length_m"),
    rotor_diameter_m: optNum(fd, "rotor_diameter_m"),
  };
  const hasTurbine = Object.values(turbine).some((v) => v !== undefined);
  const parsed = AssetInputSchema.safeParse({
    site_id: optStr(fd, "site_id"),
    kind: optStr(fd, "kind"),
    name: optStr(fd, "name"),
    code: optStr(fd, "code"),
    lat: optNum(fd, "lat"),
    lon: optNum(fd, "lon"),
    turbine: hasTurbine ? turbine : undefined,
  });
  if (!parsed.success) {
    return fail("Revisa el nombre (1–60), las coordenadas y las medidas (pala 1–150 m, rotor 1–300 m).");
  }
  const id = optStr(fd, "id");
  if (id && !z.uuid().safeParse(id).success) return fail("Activo no válido.");
  const { turbine: specs, ...asset } = parsed.data;

  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const { data: site } = await sb.from("sites").select("id, organization_id").eq("id", asset.site_id).maybeSingle();
  if (!site) return fail("No se encontró el sitio.");

  const row = {
    ...asset,
    code: asset.code ?? null,
    lat: asset.lat ?? null,
    lon: asset.lon ?? null,
    organization_id: site.organization_id,
  };
  let assetId = id;
  if (id) {
    const { data, error } = await sb.from("assets").update(row).eq("id", id).select("id");
    if (error) {
      // Mover la turbina a otro parque baja el tope de los proyectos del parque de origen.
      return fail(
        error.code === "23505"
          ? DUP_ASSET
          : (machineCapErrorMessage(error, "turbine") ?? dbErrorMessage(error, "No se pudo guardar el activo.")),
      );
    }
    if (!data?.length) return fail("No se encontró el activo.");
  } else {
    const { data, error } = await sb.from("assets").insert(row).select("id").single();
    if (error || !data) return fail(error?.code === "23505" ? DUP_ASSET : dbErrorMessage(error, "No se pudo crear el activo."));
    assetId = data.id;
  }

  if (specs && assetId && asset.kind === "wind_turbine") {
    const { error } = await sb.from("wind_turbine_specs").upsert({
      asset_id: assetId,
      manufacturer: specs.manufacturer ?? null,
      model: specs.model ?? null,
      blade_length_m: specs.blade_length_m ?? null,
      rotor_diameter_m: specs.rotor_diameter_m ?? null,
    });
    if (error) return fail(dbErrorMessage(error, "El activo se guardó, pero no las especificaciones de la turbina."));
  }
  revalidateCatalog(asset.site_id);
  return { ok: true };
}


/**
 * Elimina un activo (solo admin). `wind_turbine_specs` cae en cascada; `inspections.asset_id` es
 * ON DELETE RESTRICT, así que un activo con inspecciones nunca se borra aquí (se comprueba antes y la FK
 * lo garantiza ante carreras). No depende de INSPECTIONS_DELETE_ENABLED: sin inspecciones no hay archivos.
 */
export async function deleteAsset(id: string, confirmName: string): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  if (typeof id !== "string" || !z.uuid().safeParse(id).success) return fail("Activo no válido.");
  if (typeof confirmName !== "string") return fail("El nombre escrito no coincide con el del activo.");

  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const { data: asset } = await sb.from("assets").select("id, name, site_id").eq("id", id).maybeSingle();
  if (!asset) return fail("No se encontró el activo; quizá ya se eliminó.");
  if (confirmName.trim() !== asset.name) return fail("El nombre escrito no coincide con el del activo.");

  const { count, error: cErr } = await sb.from("inspections").select("id", { count: "exact", head: true }).eq("asset_id", id);
  if (cErr) return fail(dbErrorMessage(cErr, "No se pudo comprobar si el activo tiene inspecciones."));
  if ((count ?? 0) > 0) return fail(ASSET_HAS_INSPECTIONS);

  const { data, error } = await sb.from("assets").delete().eq("id", id).select("id");
  if (error) {
    return fail(
      error.code === "23503"
        ? ASSET_HAS_INSPECTIONS
        : (machineCapErrorMessage(error, "turbine") ?? dbErrorMessage(error, "No se pudo eliminar el activo.", "delete")),
    );
  }
  if (!data?.length) return fail("No se encontró el activo; quizá ya se eliminó.");
  revalidateCatalog(asset.site_id);
  revalidatePath(adminRoutes.projects);
  revalidatePath(adminRoutes.clients);
  revalidatePath("/portal");
  return { ok: true };
}

/**
 * «Usar posición de la última inspección» (§9.1): copia `asset_lat/asset_lon` de la inspección más
 * reciente con posición a `assets.lat/lon`. Solo admin; la posición se lee en el servidor, no del formulario,
 * y solo se escribe si el activo aún no tiene posición propia.
 */
export async function applyInspectionPosition(fd: FormData): Promise<ActionResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return gate.error;
  const id = optStr(fd, "asset_id");
  if (!id || !z.uuid().safeParse(id).success) return fail("Activo no válido.");

  const sb = await createSessionClient();
  if (!sb) return fail("El servicio no está configurado.");
  const { data: asset } = await sb.from("assets").select("id, site_id, lat, lon").eq("id", id).maybeSingle();
  if (!asset) return fail("No se encontró el activo.");
  if (asset.lat != null && asset.lon != null) return fail("El activo ya tiene posición; edítala en «Editar».");

  const { data: insp, error: inspErr } = await sb
    .from("inspections")
    .select("asset_id, created_at, asset_lat, asset_lon")
    .eq("asset_id", id)
    .not("asset_lat", "is", null)
    .not("asset_lon", "is", null);
  if (inspErr) return fail(dbErrorMessage(inspErr, "No se pudieron leer las inspecciones del activo."));
  const pos = latestInspectionPositions(insp ?? []).get(id);
  if (!pos) return fail("Ninguna inspección de este activo tiene posición.");

  const { data, error } = await sb.from("assets").update({ lat: pos.lat, lon: pos.lon }).eq("id", id).select("id");
  if (error) return fail(dbErrorMessage(error, "No se pudo guardar la posición del activo."));
  if (!data?.length) return fail("No se encontró el activo.");
  revalidateCatalog(asset.site_id);
  return { ok: true };
}
