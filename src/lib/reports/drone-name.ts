/**
 * Nombre de dron normalizado: gemelo TS de `private.normalize_drone_name` (SQL, columna `drone_models.name_key`).
 * Colapsa rachas de espacio en blanco, recorta un espacio por extremo, pasa a minúsculas y quita el prefijo `dji `.
 */
export function normalizeDroneName(name: string): string {
  return name
    .replace(/[ \t\n\r\f\v]+/g, " ")
    .replace(/^ | $/g, "")
    .toLowerCase()
    .replace(/^dji /, "");
}
