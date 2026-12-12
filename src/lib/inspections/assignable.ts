export type Person = { id: string; email: string; full_name: string | null };

/** Personas asignables a un proyecto: personal de plataforma y pilotos de la organización, sin los ya asignados, por correo. */
export function assignableUsers<S extends Person>(
  staff: S[],
  orgPilots: Person[],
  assigned: Set<string>,
): ((S & { kind: "staff" }) | (Person & { kind: "client_pilot" }))[] {
  return [
    ...staff.map((u) => ({ ...u, kind: "staff" as const })),
    ...orgPilots.map((u) => ({ ...u, kind: "client_pilot" as const })),
  ]
    .filter((u) => !assigned.has(u.id))
    .sort((a, b) => a.email.localeCompare(b.email));
}
