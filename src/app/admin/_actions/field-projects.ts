"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { FieldProjectSchema, type FieldProjectInput } from "@/contracts/inspections-admin";
import { adminRoutes } from "@/lib/admin/routes";
import {
  CONCURRENT_MESSAGE,
  crewDefaults,
  decideOrganization,
  decideProject,
  decideProjectDefaults,
  existingAccountNote,
  isUniqueViolation,
  machineCountText,
  planPilot,
  planTechnician,
  type PilotPlan,
  type TechnicianPlan,
} from "@/lib/inspections/field-project-rules";
import { requireAdminAction } from "@/lib/inspections/admin-action";
import { catalogOrgSlug, compareMachines, MAX_CATALOG_MACHINES, type CatalogMachine } from "@/lib/inspections/catalog";
import type { FieldProjectResult, FieldStep, FieldStepKey } from "@/lib/inspections/field-project";
import { machineSpecsRow, readFieldProjectForm } from "@/lib/inspections/form";
import { insertMachines } from "@/lib/inspections/machines";
import { inviteWithAccess } from "@/lib/inspections/invite";
import { createServiceClient, createSessionClient } from "@/services/supabase/server";

const NO_SERVICE = "El servicio no está configurado.";
const NEW_SITE_NAME_TAKEN = "Ya existe un parque con ese nombre en el catálogo; escógelo de la lista.";

export type SiteMachinesResult =
  | { ok: true; machines: CatalogMachine[]; truncated: boolean }
  | { ok: false; message: string };

/**
 * Máquinas (turbinas) de un parque con su fabricante, modelo y altura de buje, para precargar la lista de turbinas
 * del asistente. Solo lectura y solo admin; devuelve como máximo MAX_CATALOG_MACHINES (y avisa si hubo más).
 */
export async function listSiteMachines(siteId: string): Promise<SiteMachinesResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return { ok: false, message: "No tienes permiso para esta acción." };
  if (!z.uuid().safeParse(siteId).success) return { ok: false, message: "Parque no válido." };
  const sb = await createSessionClient();
  if (!sb) return { ok: false, message: NO_SERVICE };
  const { data, error } = await sb
    .from("assets")
    .select("name, code, wind_turbine_specs(manufacturer, model, hub_height_m)")
    .eq("site_id", siteId)
    .eq("kind", "wind_turbine")
    .order("name")
    .limit(MAX_CATALOG_MACHINES + 1);
  if (error) return { ok: false, message: "No se pudieron cargar las máquinas del parque." };
  const rows = data ?? [];
  const machines: CatalogMachine[] = rows.slice(0, MAX_CATALOG_MACHINES).map((a) => ({
    name: a.name,
    code: a.code,
    manufacturer: a.wind_turbine_specs?.manufacturer ?? null,
    model: a.wind_turbine_specs?.model ?? null,
    hub_height_m: a.wind_turbine_specs?.hub_height_m ?? null,
  }));
  machines.sort(compareMachines);
  return { ok: true, machines, truncated: rows.length > MAX_CATALOG_MACHINES };
}

/**
 * «Nuevo proyecto de campo»: organización → revisión de las cuentas → parque (del catálogo NEXUS, que se liga sin
 * copia, o «Nuevo parque», que se crea en el catálogo) → turbinas → proyecto (con piloto/asistente/dron por defecto) →
 * parque ligado → piloto → asignación → personal adicional con correo (misma lógica que el piloto). El piloto es del
 * equipo del cliente (`client_pilot`, o su Gerente marcado como que vuela); en un proyecto del propio NEXUS (cliente =
 * organización catálogo) es técnico de NEXUS. Solo admin. Cada paso reutiliza lo que ya existe (nombre/slug/código)
 * en vez de duplicar, de modo que un fallo a medias se corrige reenviando el mismo formulario. Todo va por RLS con la
 * sesión del admin; solo la invitación por correo usa la llave de servicio.
 */
export async function createFieldProject(fd: FormData): Promise<FieldProjectResult> {
  const gate = await requireAdminAction();
  if ("error" in gate) return { ok: false, message: "No tienes permiso para esta acción.", steps: [] };

  const { input, machineError } = readFieldProjectForm(fd);
  if (machineError) return { ok: false, message: machineError, steps: [] };
  const parsed = FieldProjectSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { ok: false, message: `Revisa el formulario${first ? `: ${first.message}` : "."}`, steps: [] };
  }
  const sb = await createSessionClient();
  const service = createServiceClient();
  if (!sb || !service) return { ok: false, message: NO_SERVICE, steps: [] };
  return run(sb, service, parsed.data);
}

type Sb = NonNullable<Awaited<ReturnType<typeof createSessionClient>>>;
type Service = NonNullable<ReturnType<typeof createServiceClient>>;

async function run(sb: Sb, service: Service, v: FieldProjectInput): Promise<FieldProjectResult> {
  const steps: FieldStep[] = [];
  const add = (key: FieldStepKey, label: string, status: FieldStep["status"], detail: string) =>
    steps.push({ key, label, status, detail });
  const warnings: string[] = [];
  let projectId: string | undefined;
  const dupOr = (error: { code?: string } | null | undefined, fallback: string) =>
    isUniqueViolation(error) ? CONCURRENT_MESSAGE : fallback;
  const stop = (key: FieldStepKey, label: string, detail: string): FieldProjectResult => {
    add(key, label, "failed", detail);
    return {
      ok: false,
      message: `${detail} Corrige el dato y vuelve a enviar: lo ya creado se reutiliza, no se duplica.`,
      steps,
      projectId,
    };
  };

  // Organización del catálogo de parques. Si el cliente es ella misma (proyecto del propio NEXUS), el piloto sigue
  // siendo técnico de NEXUS; en cualquier otro cliente, es del equipo del cliente.
  const { data: catOrg } = await sb.from("organizations").select("id").eq("slug", catalogOrgSlug()).maybeSingle();
  const catalogOrgId = catOrg?.id ?? null;

  // «Nuevo parque» con un nombre que ya está en el catálogo (p. ej. al reenviar): se revisa antes de escribir nada.
  // Se reutiliza si no tiene máquinas (resto de un intento fallido) o si tiene justo las pedidas; si tiene otras, es
  // otro parque y hay que escogerlo de la lista.
  let reusedNewSite: { id: string; name: string; assets: { id: string; name: string }[] } | null = null;
  if (v.site.mode === "new" && catalogOrgId) {
    const { data: found, error: foundErr } = await sb
      .from("sites")
      .select("id, name, kind")
      .eq("organization_id", catalogOrgId)
      .eq("name", v.site.name)
      .maybeSingle();
    if (foundErr) return stop("site", "Parque", "No se pudo consultar el catálogo de parques.");
    if (found) {
      if (found.kind !== "wind_farm") return stop("site", "Parque", `Ya existe «${found.name}» en el catálogo, pero no es un parque eólico.`);
      const { data: assets, error } = await sb.from("assets").select("id, name").eq("site_id", found.id);
      if (error) return stop("site", "Parque", "No se pudieron leer las máquinas del parque.");
      const have = new Set((assets ?? []).map((a) => a.name));
      const same = have.size === v.turbines.length && v.turbines.every((t) => have.has(t.name));
      if (have.size > 0 && !same) return stop("site", "Parque", NEW_SITE_NAME_TAKEN);
      reusedNewSite = { id: found.id, name: found.name, assets: assets ?? [] };
    }
  }

  // 1. Organización: se resuelve sin escribir nada. `orgId` null = el cliente es nuevo y se crea después de revisar las
  // cuentas (así un piloto rechazado no deja un cliente creado).
  let orgId: string | null;
  let orgReusedText: string | null = null;
  if (v.org.mode === "existing") {
    const { data: org, error } = await sb.from("organizations").select("id, name").eq("id", v.org.id).maybeSingle();
    if (error || !org) return stop("organization", "Cliente", "No se encontró el cliente.");
    orgId = org.id;
    orgReusedText = `«${org.name}» (existente).`;
  } else {
    const { data: found } = await sb.from("organizations").select("id, name").eq("slug", v.org.slug).maybeSingle();
    if (found) {
      const d = decideOrganization(found.name, v.org.name);
      if (d.action === "stop") return stop("organization", "Cliente", d.message);
      orgId = found.id;
      orgReusedText = `«${found.name}» ya existía con el identificador ${v.org.slug}.`;
    } else {
      orgId = null;
    }
  }
  if (orgId && orgReusedText) add("organization", "Cliente", "reused", orgReusedText);

  const isCatalogOrg = orgId !== null && catalogOrgId === orgId;
  const crewLabel = isCatalogOrg ? "Técnico" : "Piloto";
  const crewNoun = isCatalogOrg ? "técnico" : "piloto";

  // 2. Revisión previa de las cuentas (piloto principal y personal adicional con correo): evita tocar el parque y el
  // proyecto para después descubrir que alguien no se puede asignar.
  const email = v.technician.email;
  const principal: Person = { email, fullName: v.technician.full_name ?? email.split("@")[0]! };
  const extras: Person[] = v.extra_staff.filter((s) => s.email).map((s) => ({ email: s.email!, fullName: s.full_name }));
  const prepared: Prepared[] = [];
  for (const [idx, person] of [principal, ...extras].entries()) {
    const main = idx === 0;
    const r = await prepare(sb, service, person.email, orgId, isCatalogOrg);
    if ("error" in r) {
      const msg = r.error === "lookup" ? (main ? `No se pudo consultar la cuenta del ${crewNoun}.` : `No se pudo consultar la cuenta de ${person.email}.`) : r.error;
      return main ? stop("technician", crewLabel, msg) : stop("staff", `Personal: ${person.fullName}`, msg);
    }
    prepared.push({ ...r, person });
  }

  // Cuentas revisadas: ahora sí se crea el cliente nuevo.
  if (orgId === null) {
    if (v.org.mode !== "new") return stop("organization", "Cliente", "No se encontró el cliente.");
    const { data, error } = await sb.from("organizations").insert({ name: v.org.name, slug: v.org.slug }).select("id").single();
    if (error || !data) return stop("organization", "Cliente", dupOr(error, "No se pudo crear el cliente."));
    orgId = data.id;
    add("organization", "Cliente", "created", `«${v.org.name}» (${v.org.slug}).`);
  }
  const clientOrgId: string = orgId;

  // 3. Parque: del catálogo (se liga sin copia), «Nuevo parque» (se crea en el catálogo) o, con datos viejos, uno
  // propio de la organización del proyecto.
  let siteId: string;
  const noCatalog = () => stop("site", "Parque", "El catálogo de parques no está disponible.");
  if (v.site.mode === "existing") {
    const { data: site } = await sb.from("sites").select("id, name, kind, organization_id").eq("id", v.site.id).maybeSingle();
    if (!site) return stop("site", "Parque", "No se encontró el parque.");
    if (site.organization_id !== clientOrgId) return stop("site", "Parque", "El parque pertenece a otro cliente.");
    if (site.kind !== "wind_farm") return stop("site", "Parque", "El parque elegido no es un parque eólico.");
    siteId = site.id;
    add("site", "Parque", "reused", `«${site.name}» (existente).`);
  } else if (v.site.mode === "catalog") {
    // El parque debe pertenecer a la organización del catálogo; se liga tal cual al proyecto (un parque del catálogo
    // puede estar en proyectos de varios clientes).
    if (!catalogOrgId) return noCatalog();
    const { data: src } = await sb.from("sites").select("id, name, kind, organization_id").eq("id", v.site.catalog_site_id).maybeSingle();
    if (!src || src.organization_id !== catalogOrgId || src.kind !== "wind_farm") {
      return stop("site", "Parque", "El parque elegido no pertenece al catálogo NEXUS.");
    }
    siteId = src.id;
    add("site", "Parque", "reused", `«${src.name}» (catálogo NEXUS).`);
  } else {
    // «Nuevo parque»: siempre en el catálogo. Si ya existía con ese nombre se reutiliza (revisado arriba).
    if (!catalogOrgId) return noCatalog();
    if (reusedNewSite) {
      siteId = reusedNewSite.id;
      add("site", "Parque", "reused", `«${reusedNewSite.name}» ya existía en el catálogo NEXUS.`);
    } else {
      const { data, error } = await sb
        .from("sites")
        .insert({
          organization_id: catalogOrgId,
          kind: "wind_farm",
          name: v.site.name,
          state: v.site.state ?? null,
          city: v.site.city ?? null,
          lat: v.site.lat ?? null,
          lon: v.site.lon ?? null,
        })
        .select("id")
        .single();
      if (error || !data) return stop("site", "Parque", dupOr(error, "No se pudo crear el parque."));
      siteId = data.id;
      add("site", "Parque", "created", `«${v.site.name}», creado en el catálogo NEXUS.`);
    }
  }

  // 4. Máquinas. Un parque del catálogo (o uno existente) no se toca: el proyecto incluye todas sus máquinas, sin crear
  // ninguna. Solo «Nuevo parque» crea máquinas (en el catálogo), con el mismo camino que la pantalla Parques.
  if (v.site.mode !== "new") {
    const { data: machines, error } = await sb.from("assets").select("id").eq("site_id", siteId).eq("kind", "wind_turbine");
    if (error) return stop("turbines", "Turbinas", "No se pudieron leer las máquinas del parque.");
    const n = machines?.length ?? 0;
    add("turbines", "Turbinas", "reused", machineCountText(n));
  } else {
    // Parque recién creado, o reutilizado sin máquinas: se crean todas. Reutilizado con las mismas: no se crea ninguna.
    const existing = reusedNewSite?.assets ?? [];
    const made = existing.length > 0 ? { ok: true as const, created: [] } : await insertMachines(sb, catalogOrgId!, siteId, v.turbines);
    if (!made.ok) return stop("turbines", "Turbinas", dupOr(made.error, made.message));
    // Especificaciones que faltaran en las ya existentes (un intento anterior que falló a medias); no se pisan las que hay.
    if (existing.length > 0) {
      const { data: have, error: haveErr } = await sb.from("wind_turbine_specs").select("asset_id").in("asset_id", existing.map((a) => a.id));
      if (haveErr) return stop("turbines", "Turbinas", "No se pudieron leer las especificaciones de las máquinas.");
      const withSpecs = new Set((have ?? []).map((r) => r.asset_id));
      const byName = new Map(v.turbines.map((t) => [t.name, t]));
      const rows = existing
        .filter((a) => !withSpecs.has(a.id))
        .map((a) => machineSpecsRow(a.id, byName.get(a.name)!))
        .filter((r) => r !== null);
      if (rows.length > 0) {
        const { error } = await sb.from("wind_turbine_specs").insert(rows);
        if (error) return stop("turbines", "Turbinas", "No se pudieron guardar las especificaciones de las máquinas.");
      }
    }
    add(
      "turbines",
      "Turbinas",
      existing.length > 0 ? "reused" : "created",
      existing.length > 0 ? `Las ${existing.length} máquinas ya existían en el parque.` : `${made.created.length} creadas.`,
    );
  }

  // 5. Proyecto: por código si lo hay (dentro de la organización); si no, por nombre
  const p = v.project;
  const crew = crewDefaults({ name: principal.fullName, role: v.technician.role }, v.extra_staff);
  const wantDefaults = { pilot: crew.pilot, assistant: crew.assistant, drone: p.drone_model };
  const hasDefaults = Boolean(wantDefaults.pilot || wantDefaults.assistant || wantDefaults.drone);
  const namesOnly = v.extra_staff.filter((s) => !s.email).length;
  const defaultsText = [
    wantDefaults.pilot && `Piloto: ${wantDefaults.pilot}`,
    wantDefaults.assistant && `Asistente: ${wantDefaults.assistant}`,
    wantDefaults.drone && `Dron: ${wantDefaults.drone}`,
  ]
    .filter(Boolean)
    .join(" · ");
  let q = sb
    .from("projects")
    .select("id, name, status, default_pilot_name, default_assistant_name, default_drone_model")
    .eq("organization_id", clientOrgId);
  q = p.code ? q.eq("code", p.code) : q.eq("name", p.name);
  const { data: foundProjects, error: findErr } = await q.order("created_at").limit(1);
  if (findErr) return stop("project", "Proyecto", "No se pudo consultar el proyecto.");
  if (foundProjects?.[0]) {
    const d = decideProject(foundProjects[0], p.status);
    if (d.action === "stop") return stop("project", "Proyecto", d.message);
    if (d.warning) warnings.push(d.warning);
    projectId = foundProjects[0].id;
    add("project", "Proyecto", "reused", `«${foundProjects[0].name}» ya existía; no se modificó.`);
    if (hasDefaults) {
      // Un proyecto existente conserva sus datos de campo: se avisa si lo pedido es distinto.
      const w = decideProjectDefaults(foundProjects[0].name, foundProjects[0], wantDefaults);
      if (w) warnings.push(w);
      add("defaults", "Datos de campo", "reused", w ? "El proyecto ya tenía otros datos de campo; no se modificaron." : `Ya registrados en el proyecto. ${defaultsText}`);
    }
  } else {
    const { data, error } = await sb
      .from("projects")
      .insert({
        organization_id: clientOrgId,
        name: p.name,
        code: p.code ?? null,
        status: p.status,
        start_date: p.start_date ?? null,
        end_date: p.end_date ?? null,
        default_pilot_name: wantDefaults.pilot ?? null,
        default_assistant_name: wantDefaults.assistant ?? null,
        default_drone_model: wantDefaults.drone ?? null,
      })
      .select("id")
      .single();
    if (error || !data) return stop("project", "Proyecto", dupOr(error, "No se pudo crear el proyecto."));
    projectId = data.id;
    add("project", "Proyecto", "created", `«${p.name}».`);
    if (hasDefaults) {
      add(
        "defaults",
        "Datos de campo",
        "created",
        `${defaultsText}. Se copian a cada inspección nueva del proyecto.${namesOnly > 0 ? " El personal sin correo solo se registra por nombre (sin acceso a la app)." : ""}`,
      );
    }
  }

  // 6. Parque ligado al proyecto (sin copia)
  const { data: linked, error: linkErr } = await sb
    .from("project_sites")
    .select("site_id")
    .eq("project_id", projectId)
    .eq("site_id", siteId)
    .limit(1);
  if (linkErr) return stop("link", "Parque del proyecto", "No se pudo consultar el parque del proyecto.");
  if (linked?.length) {
    add("link", "Parque del proyecto", "reused", "El parque ya estaba ligado al proyecto.");
  } else {
    const { error } = await sb.from("project_sites").insert({ project_id: projectId, site_id: siteId });
    if (error) return stop("link", "Parque del proyecto", "No se pudo ligar el parque al proyecto.");
    add("link", "Parque del proyecto", "created", "Parque ligado al proyecto.");
  }

  // 7. Cuenta de una persona: piloto del cliente (invitación, reutilización o Gerente que vuela) o, en un proyecto
  // del propio NEXUS, técnico (existente: se activa o promueve si no tiene rol; si no, invitación por correo).
  const inviteNote =
    "Debe abrir el correo de invitación, definir su contraseña e iniciar sesión en la app: su proyecto y sus turbinas aparecerán en la lista.";
  const loginNote = "Debe iniciar sesión en la app con su cuenta; su proyecto y sus turbinas aparecerán en la lista.";
  type Account =
    | { error: string }
    | { userId: string; invited: boolean; status: FieldStep["status"]; detail: string; note: string };
  const provisionTechnician = async (person: Person, prof: Profile | null, pl: TechnicianPlan, who: string): Promise<Account> => {
    let note = loginNote;
    if (prof) {
      if (pl.kind === "promote" || pl.kind === "activate") {
        const patch = { ...(pl.kind === "promote" ? { platform_role: "technician" as const } : {}), is_active: true };
        const { data, error } = await sb.from("profiles").update(patch).eq("id", prof.id).select("id");
        if (error || !data?.length) return { error: `No se pudo activar la cuenta ${who}.` };
        return {
          userId: prof.id,
          invited: false,
          status: "reused",
          detail: `La cuenta ${person.email} ya existía y se ${pl.kind === "activate" ? "activó" : "habilitó como técnico"}.`,
          note: appendNote(note, existingAccountNote(pl.kind)),
        };
      }
      if (pl.kind === "resend") {
        // Invitación pendiente: se reenvía a la misma cuenta (no se crea otro usuario).
        const { error } = await service.auth.admin.inviteUserByEmail(person.email, { data: { full_name: person.fullName } });
        if (error) {
          warnings.push(`${person.email} aún no aceptó la invitación y no se pudo reenviar; pídele que revise su correo o reintenta más tarde.`);
          return { userId: prof.id, invited: false, status: "reused", detail: `La cuenta ${person.email} existe, pero aún no aceptó la invitación.`, note };
        }
        note = inviteNote;
        return { userId: prof.id, invited: true, status: "reused", detail: `La cuenta ${person.email} aún no aceptó la invitación; se reenvió.`, note };
      }
      return {
        userId: prof.id,
        invited: false,
        status: "reused",
        detail: `La cuenta ${person.email} ya existía (${prof.platform_role === "service" ? "servicio" : "técnico"}).`,
        note: appendNote(note, existingAccountNote(pl.kind)),
      };
    }
    const res = await inviteWithAccess(service, sb, { email: person.email, full_name: person.fullName, kind: "staff", platform_role: "technician" });
    if (!res.ok) return { error: res.message };
    return { userId: res.userId, invited: true, status: "created", detail: `Invitación enviada a ${person.email}.`, note: inviteNote };
  };
  const resentText = (mail: string, r: "sent" | "failed" | null) =>
    r === "sent"
      ? `La cuenta ${mail} aún no aceptó la invitación; se reenvió.`
      : r === "failed"
        ? `La cuenta ${mail} existe, pero aún no aceptó la invitación.`
        : null;
  const provision = async (pr: Prepared, main: boolean): Promise<Account> => {
    const { person, profile: prof, plan } = pr;
    const who = main ? `del ${crewNoun}` : `de ${person.email}`;
    if (plan.kind === "technician") return provisionTechnician(person, prof, plan.technician, who);
    if (plan.kind === "invite_client_pilot") {
      // Mismo mecanismo que «Dar de alta piloto» del panel del cliente (también reutiliza una cuenta sin acceso).
      const res = await inviteWithAccess(service, sb, {
        email: person.email,
        full_name: person.fullName,
        kind: "client",
        organization_id: clientOrgId,
        member_role: "client_pilot",
      });
      if (!res.ok) return { error: res.message };
      if (res.reused) {
        return { userId: res.userId, invited: false, status: "reused", detail: res.message ?? `La cuenta ${person.email} ya existía; quedó como piloto del cliente.`, note: loginNote };
      }
      return { userId: res.userId, invited: true, status: "created", detail: `Invitación enviada a ${person.email} como piloto del cliente.`, note: inviteNote };
    }
    const userId = prof!.id;
    const wasActive = prof!.is_active;
    if (!wasActive) {
      const { data, error } = await sb.from("profiles").update({ is_active: true }).eq("id", userId).select("id");
      if (error || !data?.length) return { error: `No se pudo activar la cuenta ${who}.` };
    }
    const activated = wasActive ? "" : " Se activó la cuenta.";
    let note = appendNote(loginNote, existingAccountNote("reuse"));
    if (plan.kind === "manager_flies") {
      // El Gerente sigue siendo Gerente (conserva su portal); la marca `flies` lo deja volar en los proyectos del cliente.
      // Va antes del reenvío: si falla, no sale ningún correo.
      const { data, error } = await sb
        .from("organization_members")
        .update({ flies: true })
        .eq("organization_id", clientOrgId)
        .eq("user_id", userId)
        .eq("role", "client_manager")
        .select("user_id");
      if (error || !data?.length) return { error: `No se pudo marcar a ${person.email} como Gerente que vuela.` };
    }
    // ¿Nunca aceptó la invitación? Se reenvía, igual que con un técnico pendiente (si no se puede consultar, no se reenvía).
    let resent: "sent" | "failed" | null = null;
    const { data: au } = await service.auth.admin.getUserById(userId);
    if (au?.user && !au.user.email_confirmed_at) {
      const { error } = await service.auth.admin.inviteUserByEmail(person.email, { data: { full_name: person.fullName } });
      if (error) {
        warnings.push(`${person.email} aún no aceptó la invitación y no se pudo reenviar; pídele que revise su correo o reintenta más tarde.`);
        resent = "failed";
      } else {
        note = inviteNote;
        resent = "sent";
      }
    }
    const invitedNow = resent === "sent";
    if (plan.kind === "manager_flies") {
      const resentMsg = resentText(person.email, resent);
      return { userId, invited: invitedNow, status: "reused", detail: `${resentMsg ? `${resentMsg} También vuela.` : `${person.email} es Gerente del cliente: también vuela.`}${activated}`, note };
    }
    return { userId, invited: invitedNow, status: "reused", detail: `${resentText(person.email, resent) ?? `${person.email} ya era piloto del cliente.`}${activated}`, note };
  };
  // 8. Asignación al proyecto (idempotente)
  const assign = async (userId: string): Promise<{ error: "lookup" | "insert" } | { created: boolean }> => {
    const { data: assigned, error: asErr } = await sb
      .from("project_assignments")
      .select("user_id")
      .eq("project_id", projectId!)
      .eq("user_id", userId)
      .limit(1);
    if (asErr) return { error: "lookup" };
    if (assigned?.length) return { created: false };
    const { error } = await sb.from("project_assignments").insert({ project_id: projectId!, user_id: userId });
    return error ? { error: "insert" } : { created: true };
  };

  // Piloto (o técnico) principal
  const acct = await provision(prepared[0]!, true);
  if ("error" in acct) return stop("technician", crewLabel, acct.error);
  add("technician", crewLabel, acct.status, acct.detail);
  const invited = acct.invited;
  const technicianNote = acct.note;
  const asg = await assign(acct.userId);
  if ("error" in asg) {
    return asg.error === "lookup"
      ? stop("assignment", "Asignación", "No se pudo consultar la asignación.")
      : stop("assignment", "Asignación", `No se pudo asignar al ${crewNoun} al proyecto.`);
  }
  add(
    "assignment",
    "Asignación",
    asg.created ? "created" : "reused",
    asg.created ? `${crewLabel} asignado al proyecto.` : `El ${crewNoun} ya estaba asignado al proyecto.`,
  );

  // Personal adicional con correo: mismo flujo, un paso por persona
  const staffNotes: string[] = [];
  for (const pr of prepared.slice(1)) {
    const label = `Personal: ${pr.person.fullName}`;
    const a = await provision(pr, false);
    if ("error" in a) return stop("staff", label, a.error);
    const g = await assign(a.userId);
    if ("error" in g) {
      return stop("staff", label, g.error === "lookup" ? "No se pudo consultar la asignación." : `No se pudo asignar a ${pr.person.email} al proyecto.`);
    }
    add("staff", label, a.status === "created" || g.created ? "created" : "reused", `${a.detail} ${g.created ? "Asignado al proyecto." : "Ya estaba asignado al proyecto."}`);
    staffNotes.push(`${pr.person.fullName} (${pr.person.email}): ${a.note}`);
  }

  revalidatePath(adminRoutes.projects);
  revalidatePath(adminRoutes.parks);
  revalidatePath(adminRoutes.clients);
  revalidatePath(adminRoutes.team);
  return { ok: true, projectId, steps, warnings, invited, technicianEmail: email, technicianNote, staffNotes };
}

type Profile = { id: string; email: string | null; platform_role: "admin" | "technician" | "service" | null; is_active: boolean };
type Person = { email: string; fullName: string };
/** Plan de cada persona; en un proyecto del propio NEXUS lleva además el plan de técnico. */
type PersonPlan = Exclude<PilotPlan, { kind: "fail" } | { kind: "technician" }> | { kind: "technician"; technician: TechnicianPlan };
type Prepared = { person: Person; profile: Profile | null; plan: PersonPlan };

const appendNote = (base: string, extra: string | null) => (extra ? `${base} ${extra}` : base);

/** Revisión previa de una cuenta por correo: qué hacer con ella en el cliente `orgId` (null: aún no existe) o por qué se detiene el alta. */
async function prepare(
  sb: Sb,
  service: Service,
  email: string,
  orgId: string | null,
  isCatalogOrg: boolean,
): Promise<{ profile: Profile | null; plan: PersonPlan } | { error: string }> {
  const { data: profile, error: profileErr } = await sb
    .from("profiles")
    .select("id, email, platform_role, is_active")
    .eq("email", email)
    .maybeSingle();
  if (profileErr) return { error: "lookup" };
  let memberships: { organization_id: string; role: string }[] = [];
  if (profile) {
    const { data, error } = await sb.from("organization_members").select("organization_id, role").eq("user_id", profile.id);
    if (error) return { error: "lookup" };
    memberships = data ?? [];
  }
  const m = memberships.find((x) => x.organization_id === orgId) ?? memberships[0];
  const pilot = planPilot(
    { platformRole: profile?.platform_role ?? null, membership: m ? { organizationId: m.organization_id, role: m.role } : null },
    orgId,
    isCatalogOrg,
  );
  if (pilot.kind === "fail") return { error: pilot.message };
  if (pilot.kind !== "technician") return { profile, plan: pilot };

  // Proyecto del propio NEXUS: reglas de técnico. ¿Ya aceptó la invitación? (null = se desconoce; no se reenvía nada)
  let confirmed: boolean | null = null;
  if (profile?.platform_role && profile.is_active) {
    const { data: u } = await service.auth.admin.getUserById(profile.id);
    if (u?.user) confirmed = Boolean(u.user.email_confirmed_at);
  }
  const technician = planTechnician(profile, memberships.length > 0, confirmed);
  if (technician.kind === "stop") return { error: technician.message };
  return { profile, plan: { kind: "technician", technician } };
}
