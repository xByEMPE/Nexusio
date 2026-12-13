export type Blade = "A" | "B" | "C";
const BLADES: Blade[] = ["A", "B", "C"];

/** Lee las casillas blade_A/B/C; null si no hay ninguna marcada. */
export function parseRequiredBlades(fd: FormData): Blade[] | null {
  const picked = BLADES.filter((b) => fd.get(`blade_${b}`) === "on");
  return picked.length ? picked : null;
}

/** «Carga cerrada el dd/mm/aaaa» en hora de Ciudad de México. */
export function closedLabel(iso: string): string {
  const parts = new Intl.DateTimeFormat("es-MX", {
    timeZone: "America/Mexico_City",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `Carga cerrada el ${get("day")}/${get("month")}/${get("year")}`;
}

/** «Reabrir carga» se ofrece en una carga cerrada, con permiso, y nunca en una inspección aprobada. */
export function canReopenUpload({ closedAt, status, canEdit }: { closedAt: string | undefined | null; status: string; canEdit: boolean }): boolean {
  return Boolean(closedAt) && canEdit && status !== "approved";
}

export function closureErrorMessage(code: string | undefined): string {
  switch (code) {
    case "not_allowed":
      return "No tienes permiso para cambiar este proyecto.";
    case "inspection_deleting":
      return "La inspección se está eliminando.";
    case "invalid_blades":
      return "Marca al menos una pala.";
    default:
      return "No fue posible guardar el cambio.";
  }
}
