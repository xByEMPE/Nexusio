export type Person = { id: string; email: string; full_name: string | null };

/**
 * Quién vuela por un cliente: su piloto (`client_pilot`) o su Gerente marcado «También vuela» (`flies`).
 * Mismo criterio que `private.is_client_flyer` en la base.
 */
export function isClientFlyer(m: { role: string; flies: boolean }): boolean {
  return m.role === "client_pilot" || (m.role === "client_manager" && m.flies);
}

/**
 * Personas asignables a un proyecto: personal de plataforma y quienes vuelan por la organización (pilotos y su
 * Gerente que vuela, `is_manager`), sin los ya asignados, por correo.
 */
export function assignableUsers<S extends Person>(
  staff: S[],
  orgPilots: (Person & { is_manager?: boolean })[],
  assigned: Set<string>,
): ((S & { kind: "staff" }) | (Person & { kind: "client_pilot" | "client_manager" }))[] {
  return [
    ...staff.map((u) => ({ ...u, kind: "staff" as const })),
    ...orgPilots.map(({ is_manager, ...u }) => ({ ...u, kind: is_manager ? ("client_manager" as const) : ("client_pilot" as const) })),
  ]
    .filter((u) => !assigned.has(u.id))
    .sort((a, b) => a.email.localeCompare(b.email));
}

/**
 * Filas de `project_assignments` sin los Lectores (`client_viewer`) del cliente: un Lector registrado en el proyecto
 * solo lo ve en el portal, no es personal ni piloto, así que no aparece en «Pilotos asignados».
 */
export function withoutViewers<A extends { user_id: string }>(assigned: A[], viewerIds: Iterable<string>): A[] {
  const viewers = new Set(viewerIds);
  return assigned.filter((a) => !viewers.has(a.user_id));
}

/**
 * Etiqueta de una persona asignada a un proyecto: personal de plataforma (tiene rol de plataforma), Gerente del
 * cliente o piloto. Se decide por la membresía, no por estar activa, así un Gerente desactivado sigue como «Gerente».
 */
export function assignedPersonLabel(platformRole: string | null, memberRole: string | null): "platform" | "manager" | "pilot" {
  if (platformRole !== null) return "platform";
  return memberRole === "client_manager" ? "manager" : "pilot";
}
