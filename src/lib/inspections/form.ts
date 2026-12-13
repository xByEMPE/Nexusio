/** Texto recortado; vacío o ausente → undefined. */
export function optStr(fd: FormData, k: string): string | undefined {
  const v = String(fd.get(k) ?? "").trim();
  return v === "" ? undefined : v;
}

/** Número; vacío o ausente → undefined; texto no numérico → NaN (que Zod rechaza). */
export function optNum(fd: FormData, k: string): number | undefined {
  const v = optStr(fd, k);
  return v === undefined ? undefined : Number(v.replace(",", "."));
}

/** Contactos en texto, uno por línea: «Rol | Nombre | correo» (el correo es opcional). */
export function parseContacts(raw: string): { role: string; name: string; email?: string }[] {
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [role = "", name = "", email = ""] = line.split("|").map((p) => p.trim());
      return email ? { role, name, email } : { role, name };
    });
}

export function formatContacts(contacts: unknown): string {
  if (!Array.isArray(contacts)) return "";
  return contacts
    .map((c) => {
      const o = (c ?? {}) as { role?: unknown; name?: unknown; email?: unknown };
      return [o.role, o.name, o.email].filter((p) => typeof p === "string" && p).join(" | ");
    })
    .join("\n");
}

/** Una máquina del alta de un parque: nombre (o código) y sus especificaciones de turbina. */
export type MachineRow = {
  name: string;
  manufacturer?: string;
  model?: string;
  hub_height_m?: number;
  rotor_diameter_m?: number;
  blade_length_m?: number;
};
export type MachineRowError = { line: number; message: string };
type MachineSpecs = Omit<MachineRow, "name">;

/** Máximo de máquinas por alta (igual que MAX_FIELD_TURBINES del contrato). */
export const MAX_MACHINES = 300;
/** Formato de los renglones de máquinas, igual en la pantalla Parques y en el asistente. */
export const MACHINE_ROW_FORMAT = "nombre | fabricante | modelo | buje | rotor | pala";
export const MACHINE_ROWS_EXAMPLE = "WTG 01 | Vestas | V136 | 82 | 136 | 66.7\nWTG 02 | Vestas | V136 | 82\nWTG 03 | Goldwind | GW87";
const DECIMAL = /^-?\d+([.,]\d+)?$/;

/** Medidas en metros: altura de buje, diámetro de rotor y largo de pala (rangos del contrato). */
const MEASURES = [
  { key: "hub_height_m", label: "La altura de buje", min: 1, max: 200 },
  { key: "rotor_diameter_m", label: "El diámetro de rotor", min: 1, max: 300 },
  { key: "blade_length_m", label: "El largo de pala", min: 1, max: 150 },
] as const;

/** Fabricante y modelo son obligatorios (renglones y numeración por defecto); buje, rotor y pala, opcionales. */
function missingIdentity(manufacturer: string, model: string): string | null {
  if (manufacturer === "") return "Falta el fabricante.";
  if (model === "") return "Falta el modelo.";
  return null;
}

/** Valida fabricante, modelo y medidas (texto crudo); devuelve las especificaciones o el primer error. */
function readSpecs(raw: { manufacturer: string; model: string; hub: string; rotor: string; blade: string }): MachineSpecs | { error: string } {
  if (raw.manufacturer.length > 80) return { error: "El fabricante no puede pasar de 80 caracteres." };
  if (raw.model.length > 80) return { error: "El modelo no puede pasar de 80 caracteres." };
  const specs: MachineSpecs = {};
  if (raw.manufacturer !== "") specs.manufacturer = raw.manufacturer;
  if (raw.model !== "") specs.model = raw.model;
  const values = { hub_height_m: raw.hub, rotor_diameter_m: raw.rotor, blade_length_m: raw.blade };
  for (const { key, label, min, max } of MEASURES) {
    const v = values[key];
    if (v === "") continue;
    // Solo decimales con punto o coma: Number() aceptaría «1e1» o «0x10».
    const n = DECIMAL.test(v) ? Number(v.replace(",", ".")) : NaN;
    if (!Number.isFinite(n) || n < min || n > max) return { error: `${label} debe ser un número entre ${min} y ${max} m.` };
    specs[key] = n;
  }
  return specs;
}

/**
 * Máquinas en texto, una por línea: «nombre | fabricante | modelo | buje | rotor | pala» (buje, rotor y pala en
 * metros y opcionales). Se ignoran líneas vacías y las que empiezan con «#». Los errores llevan el número de línea
 * original. Es el único lector de renglones: lo usan la pantalla Parques y el «Nuevo parque» del asistente.
 */
export function parseTurbineList(raw: string): { turbines: MachineRow[]; errors: MachineRowError[] } {
  const turbines: MachineRow[] = [];
  const errors: MachineRowError[] = [];
  const firstSeen = new Map<string, number>();
  let overflowReported = false;

  raw.split(/\r?\n/).forEach((text, i) => {
    const line = i + 1;
    const trimmed = text.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;
    const err = (message: string) => errors.push({ line, message });

    const cols = trimmed.split("|").map((p) => p.trim());
    if (cols.length > 6) return err(`Demasiadas columnas: usa «${MACHINE_ROW_FORMAT}».`);
    const [name = "", manufacturer = "", model = "", hub = "", rotor = "", blade = ""] = cols;
    if (name === "") return err("Falta el nombre de la máquina.");
    if (name.length > 60) return err("El nombre de la máquina no puede pasar de 60 caracteres.");
    const missing = missingIdentity(manufacturer, model);
    if (missing) return err(missing);
    const specs = readSpecs({ manufacturer, model, hub, rotor, blade });
    if ("error" in specs) return err(specs.error);

    const prev = firstSeen.get(name);
    if (prev !== undefined) return err(`«${name}» está repetida (ya aparece en la línea ${prev}).`);
    firstSeen.set(name, line);
    if (turbines.length >= MAX_MACHINES) {
      if (!overflowReported) err(`Máximo ${MAX_MACHINES} máquinas por parque.`);
      overflowReported = true;
      return;
    }
    turbines.push({ name, ...specs });
  });
  return { turbines, errors };
}

/** Numeración por defecto: «WTG 01» … con 2 dígitos, o 3 desde 100 máquinas («WTG 001» … «WTG 120»). */
export function defaultMachineNames(count: number): string[] {
  const width = count >= 100 ? 3 : 2;
  return Array.from({ length: count }, (_, i) => `WTG ${String(i + 1).padStart(width, "0")}`);
}

/** Casilla «Usar numeración por defecto» y sus campos (mismos nombres en la pantalla Parques y en el asistente). */
export const MACHINE_FIELDS = {
  rows: "machines",
  useDefault: "machines_default",
  count: "machine_count",
  manufacturer: "machine_manufacturer",
  model: "machine_model",
  hub: "machine_hub_height_m",
  rotor: "machine_rotor_diameter_m",
  blade: "machine_blade_length_m",
} as const;

/** «Línea 3: … Línea 7: …», con a lo más 5 errores y el número de los demás. */
export function lineErrorsText(errors: MachineRowError[]): string {
  const shown = errors.slice(0, 5).map((e) => `Línea ${e.line}: ${e.message}`);
  const more = errors.length > 5 ? ` (y ${errors.length - 5} más)` : "";
  return `${shown.join(" ")}${more}`;
}

/**
 * Máquinas de un «Nuevo parque»: los renglones escritos o, con «Usar numeración por defecto», WTG 01…N con el
 * fabricante y el modelo (obligatorios) y las medidas comunes. No escribe nada: devuelve las máquinas o el mensaje del primer problema. Sin máquinas es error.
 */
export function readMachines(fd: FormData): { ok: true; machines: MachineRow[] } | { ok: false; message: string } {
  const F = MACHINE_FIELDS;
  if (fd.get(F.useDefault) === null) {
    const { turbines, errors } = parseTurbineList(String(fd.get(F.rows) ?? ""));
    if (errors.length > 0) return { ok: false, message: `Revisa la lista de máquinas. ${lineErrorsText(errors)}` };
    if (turbines.length === 0) return { ok: false, message: "Agrega al menos una máquina." };
    return { ok: true, machines: turbines };
  }
  const countRaw = optStr(fd, F.count) ?? "";
  const count = /^\d+$/.test(countRaw) ? Number(countRaw) : NaN;
  if (!Number.isInteger(count) || count < 1 || count > MAX_MACHINES) {
    return { ok: false, message: `El número de máquinas debe ser un entero entre 1 y ${MAX_MACHINES}.` };
  }
  const manufacturer = optStr(fd, F.manufacturer) ?? "";
  const model = optStr(fd, F.model) ?? "";
  const missing = missingIdentity(manufacturer, model);
  if (missing) return { ok: false, message: missing };
  const specs = readSpecs({
    manufacturer,
    model,
    hub: optStr(fd, F.hub) ?? "",
    rotor: optStr(fd, F.rotor) ?? "",
    blade: optStr(fd, F.blade) ?? "",
  });
  if ("error" in specs) return { ok: false, message: `Revisa las medidas comunes: ${specs.error}` };
  return { ok: true, machines: defaultMachineNames(count).map((name) => ({ name, ...specs })) };
}

/** Fila de `wind_turbine_specs` de una máquina; null si no trae ningún dato. */
export function machineSpecsRow(assetId: string, m: MachineRow) {
  const row = {
    asset_id: assetId,
    manufacturer: m.manufacturer ?? null,
    model: m.model ?? null,
    hub_height_m: m.hub_height_m ?? null,
    rotor_diameter_m: m.rotor_diameter_m ?? null,
    blade_length_m: m.blade_length_m ?? null,
  };
  const hasData = [row.manufacturer, row.model, row.hub_height_m, row.rotor_diameter_m, row.blade_length_m].some((v) => v !== null);
  return hasData ? row : null;
}

/**
 * Personal de campo adicional: filas con campos repetidos `staff_name` / `staff_role` / `staff_email` (alineados
 * por posición). Las filas totalmente vacías se ignoran; las incompletas llegan a Zod para que dé el mensaje.
 */
function readExtraStaff(fd: FormData): { full_name?: string; role?: string; email?: string }[] {
  const names = fd.getAll("staff_name");
  const roles = fd.getAll("staff_role");
  const emails = fd.getAll("staff_email");
  const clean = (v: FormDataEntryValue | undefined) => {
    const t = typeof v === "string" ? v.trim() : "";
    return t === "" ? undefined : t;
  };
  const rows: { full_name?: string; role?: string; email?: string }[] = [];
  for (let i = 0; i < Math.max(names.length, emails.length); i++) {
    const full_name = clean(names[i]);
    const email = clean(emails[i])?.toLowerCase();
    if (full_name === undefined && email === undefined) continue;
    rows.push({ full_name, role: clean(roles[i]) ?? "assistant", ...(email ? { email } : {}) });
  }
  return rows;
}

/**
 * Lee el formulario «Nuevo proyecto de campo» y arma la entrada del contrato `FieldProjectSchema`.
 * No valida: las máquinas se leen aquí (con sus errores por línea) y el resto lo valida Zod.
 */
export function readFieldProjectForm(fd: FormData): { input: unknown; machineError?: string } {
  // Solo «Nuevo parque» lleva máquinas: un parque del catálogo se liga con las suyas.
  const read = optStr(fd, "site_mode") === "new" ? readMachines(fd) : ({ ok: true, machines: [] } as const);
  const turbines = read.ok ? read.machines : [];
  const input = {
    org:
      optStr(fd, "org_mode") === "new"
        ? { mode: "new", name: optStr(fd, "org_name"), slug: optStr(fd, "org_slug") }
        : { mode: "existing", id: optStr(fd, "organization_id") },
    site:
      optStr(fd, "site_mode") === "catalog"
        ? { mode: "catalog", catalog_site_id: optStr(fd, "catalog_site_id") }
        : optStr(fd, "site_mode") === "new"
        ? {
            mode: "new",
            kind: "wind_farm",
            name: optStr(fd, "site_name"),
            state: optStr(fd, "site_state"),
            city: optStr(fd, "site_city"),
            lat: optNum(fd, "site_lat"),
            lon: optNum(fd, "site_lon"),
          }
        : { mode: "existing", id: optStr(fd, "site_id") },
    turbines,
    project: {
      name: optStr(fd, "project_name"),
      code: optStr(fd, "project_code"),
      status: optStr(fd, "project_status") ?? "in_field",
      start_date: optStr(fd, "start_date"),
      end_date: optStr(fd, "end_date"),
      drone_model: optStr(fd, "drone_model"),
    },
    technician: {
      email: optStr(fd, "technician_email")?.toLowerCase(),
      full_name: optStr(fd, "technician_name"),
      role: optStr(fd, "technician_role") ?? "pilot",
    },
    extra_staff: readExtraStaff(fd),
  };
  return read.ok ? { input } : { input, machineError: read.message };
}
