import { describe, expect, test } from "vitest";
import { FieldProjectSchema } from "@/contracts/inspections-admin";
import { defaultMachineNames, formatContacts, optNum, optStr, parseContacts, parseMachineRows, readFieldProjectForm, readMachines } from "./form";

describe("form helpers", () => {
  test("optStr / optNum", () => {
    const fd = new FormData();
    fd.set("a", "  hola ");
    fd.set("b", " ");
    fd.set("n", "52,5");
    fd.set("x", "abc");
    expect(optStr(fd, "a")).toBe("hola");
    expect(optStr(fd, "b")).toBeUndefined();
    expect(optStr(fd, "z")).toBeUndefined();
    expect(optNum(fd, "n")).toBe(52.5);
    expect(optNum(fd, "b")).toBeUndefined();
    expect(optNum(fd, "x")).toBeNaN();
  });
  test("contactos ida y vuelta", () => {
    const parsed = parseContacts("Cliente | Ana Pérez | ana@x.co\n\nPiloto | Luis");
    expect(parsed).toEqual([
      { role: "Cliente", name: "Ana Pérez", email: "ana@x.co" },
      { role: "Piloto", name: "Luis" },
    ]);
    expect(parseContacts(formatContacts(parsed))).toEqual(parsed);
    expect(formatContacts(null)).toBe("");
  });
});

describe("parseMachineRows (renglones de máquinas)", () => {
  test("lee nombre | fabricante | modelo | buje | rotor | pala, con las tres medidas opcionales", () => {
    const r = parseMachineRows("WTG 01 | Vestas | V136 | 82 | 136 | 66,7\nWTG 02 | Vestas | V136\nWTG 03 | Goldwind | GW87 | | 87");
    expect(r.errors).toEqual([]);
    expect(r.turbines).toEqual([
      { name: "WTG 01", manufacturer: "Vestas", model: "V136", hub_height_m: 82, rotor_diameter_m: 136, blade_length_m: 66.7 },
      { name: "WTG 02", manufacturer: "Vestas", model: "V136" },
      { name: "WTG 03", manufacturer: "Goldwind", model: "GW87", rotor_diameter_m: 87 },
    ]);
  });
  test("ignora líneas vacías y comentarios, y conserva el número de línea original", () => {
    const r = parseMachineRows("# lista\n\nA | V | M\n   \n# otra\nA | V | M");
    expect(r.turbines).toEqual([{ name: "A", manufacturer: "V", model: "M" }]);
    expect(r.errors).toEqual([{ line: 6, message: expect.stringContaining("línea 3") }]);
  });
  test("nombre demasiado largo", () => {
    expect(parseMachineRows(`${"x".repeat(61)} | V | M`).errors).toEqual([{ line: 1, message: expect.stringContaining("60") }]);
  });
  test.each([
    ["sin nombre", " | V | M"],
    ["sin fabricante", "A"],
    ["sin modelo", "A | Vestas"],
    ["fabricante largo", `A | ${"v".repeat(81)} | M`],
    ["buje fuera de rango", "A | V | M | 0"],
    ["rotor fuera de rango", "A | V | M | 80 | 301"],
    ["pala fuera de rango", "A | V | M | 80 | 100 | 151"],
    ["medida no decimal", "A | V | M | 1e2"],
    ["demasiadas columnas", "A | V | M | 1 | 2 | 3 | 4"],
  ])("rechaza %s con «Línea 1»", (_n, raw) => {
    const r = parseMachineRows(raw);
    expect(r.turbines).toEqual([]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]!.line).toBe(1);
  });
  test("el aviso de máximo se da una sola vez", () => {
    const raw = Array.from({ length: 305 }, (_, i) => `T${i} | V | M`).join("\n");
    const r = parseMachineRows(raw);
    expect(r.turbines).toHaveLength(300);
    expect(r.errors.filter((e) => e.message.includes("300"))).toHaveLength(1);
  });
});

describe("defaultMachineNames", () => {
  test("3 máquinas: dos dígitos", () => {
    const n = defaultMachineNames(3);
    expect(n).toEqual(["WTG 01", "WTG 02", "WTG 03"]);
  });
  test("120 máquinas: tres dígitos", () => {
    const n = defaultMachineNames(120);
    expect(n).toHaveLength(120);
    expect(n[0]).toBe("WTG 001");
    expect(n[119]).toBe("WTG 120");
  });
  test("99 máquinas aún con dos dígitos; 100 ya con tres", () => {
    expect(defaultMachineNames(99).at(-1)).toBe("WTG 99");
    expect(defaultMachineNames(100)[0]).toBe("WTG 001");
  });
});

describe("readMachines", () => {
  const withDefault = (over: Record<string, string>) => {
    const fd = new FormData();
    fd.set("machines_default", "on");
    for (const [k, v] of Object.entries(over)) fd.set(k, v);
    return fd;
  };
  test("renglones: errores con «Línea N»", () => {
    const fd = new FormData();
    fd.set("machines", "A | V | M\nB");
    expect(readMachines(fd)).toEqual({ ok: false, message: expect.stringContaining("Línea 2: Falta el fabricante.") });
  });
  test("sin renglones: pide al menos una máquina", () => {
    expect(readMachines(new FormData())).toEqual({ ok: false, message: "Agrega al menos una máquina." });
  });
  const id = { machine_manufacturer: "Vestas", machine_model: "V136" };
  test("numeración por defecto: WTG 01…N con las medidas comunes; ignora los renglones", () => {
    const r = readMachines(withDefault({ machine_count: "2", ...id, machine_hub_height_m: "82,5", machines: "basura" }));
    expect(r).toEqual({
      ok: true,
      machines: [
        { name: "WTG 01", manufacturer: "Vestas", model: "V136", hub_height_m: 82.5 },
        { name: "WTG 02", manufacturer: "Vestas", model: "V136", hub_height_m: 82.5 },
      ],
    });
  });
  test("numeración por defecto sin medidas: nombres con fabricante y modelo", () => {
    expect(readMachines(withDefault({ machine_count: "1", ...id }))).toEqual({
      ok: true,
      machines: [{ name: "WTG 01", manufacturer: "Vestas", model: "V136" }],
    });
  });
  test("numeración por defecto sin fabricante o sin modelo: mismo mensaje que los renglones", () => {
    expect(readMachines(withDefault({ machine_count: "2" }))).toEqual({ ok: false, message: "Falta el fabricante." });
    expect(readMachines(withDefault({ machine_count: "2", machine_manufacturer: "  ", machine_model: "V136" }))).toEqual({
      ok: false,
      message: "Falta el fabricante.",
    });
    expect(readMachines(withDefault({ machine_count: "2", machine_manufacturer: "Vestas" }))).toEqual({ ok: false, message: "Falta el modelo." });
  });
  test.each([[""], ["0"], ["301"], ["2.5"], ["abc"], ["-3"]])("número de máquinas no válido «%s»", (count) => {
    expect(readMachines(withDefault({ machine_count: count }))).toEqual({ ok: false, message: "El número de máquinas debe ser un entero entre 1 y 300." });
  });
  test("medida común fuera de rango", () => {
    expect(readMachines(withDefault({ machine_count: "3", ...id, machine_blade_length_m: "200" }))).toMatchObject({ ok: false, message: expect.stringContaining("pala") });
  });
});

describe("readFieldProjectForm", () => {
  const base = () => {
    const fd = new FormData();
    fd.set("org_mode", "new");
    fd.set("org_name", "Cliente Z");
    fd.set("org_slug", "cliente-z");
    fd.set("site_mode", "new");
    fd.set("site_name", "Parque Z");
    fd.set("machines", "WTG-01 | Vestas | V136\nWTG-02 | Vestas | V136");
    fd.set("project_name", "Campaña 2026");
    fd.set("technician_email", "Tec@Ejemplo.com");
    return fd;
  };
  test("arma la entrada con organización y sitio nuevos, estado por defecto y correo en minúsculas", () => {
    const { input, machineError } = readFieldProjectForm(base());
    expect(machineError).toBeUndefined();
    expect(input).toMatchObject({
      org: { mode: "new", name: "Cliente Z", slug: "cliente-z" },
      site: { mode: "new", name: "Parque Z", kind: "wind_farm" },
      turbines: [
        { name: "WTG-01", manufacturer: "Vestas", model: "V136" },
        { name: "WTG-02", manufacturer: "Vestas", model: "V136" },
      ],
      project: { name: "Campaña 2026", status: "in_field" },
      technician: { email: "tec@ejemplo.com" },
    });
  });
  test("organización y sitio existentes: no lee máquinas", () => {
    const fd = base();
    fd.set("org_mode", "existing");
    fd.set("organization_id", "6f1c0c2e-3b0e-4c8e-9f0a-2d3a4b5c6d7e");
    fd.set("site_mode", "existing");
    fd.set("site_id", "7f1c0c2e-3b0e-4c8e-9f0a-2d3a4b5c6d7e");
    fd.set("machines", "renglón inválido");
    const { input, machineError } = readFieldProjectForm(fd);
    expect(machineError).toBeUndefined();
    expect(input).toMatchObject({
      org: { mode: "existing", id: "6f1c0c2e-3b0e-4c8e-9f0a-2d3a4b5c6d7e" },
      site: { mode: "existing", id: "7f1c0c2e-3b0e-4c8e-9f0a-2d3a4b5c6d7e" },
      turbines: [],
    });
  });
  test("«Nuevo parque»: devuelve el error de las máquinas con su línea", () => {
    const fd = base();
    fd.set("machines", "A | V | M\nA | V | M");
    expect(readFieldProjectForm(fd).machineError).toContain("Línea 2:");
  });
  test("correo inválido y sin organización ni sitio existentes quedan para que Zod los rechace", () => {
    const fd = new FormData();
    fd.set("project_name", "P");
    fd.set("technician_email", "no-es-correo");
    const { input } = readFieldProjectForm(fd);
    expect(input).toMatchObject({
      org: { mode: "existing", id: undefined },
      site: { mode: "existing", id: undefined },
      technician: { email: "no-es-correo" },
    });
    expect(FieldProjectSchema.safeParse(input).success).toBe(false);
  });
  test("personal adicional: filas alineadas, las vacías se ignoran y el correo se pasa a minúsculas", () => {
    const fd = base();
    fd.append("staff_name", "Luis Gómez");
    fd.append("staff_role", "pilot");
    fd.append("staff_email", "Luis@Ejemplo.com");
    fd.append("staff_name", "");
    fd.append("staff_role", "assistant");
    fd.append("staff_email", "");
    fd.append("staff_name", "Marta Ruiz");
    fd.append("staff_role", "assistant");
    fd.append("staff_email", "");
    fd.set("technician_role", "pilot");
    fd.set("drone_model", "DJI M300");
    const { input } = readFieldProjectForm(fd);
    expect(input).toMatchObject({
      technician: { email: "tec@ejemplo.com", role: "pilot" },
      project: { drone_model: "DJI M300" },
      extra_staff: [
        { full_name: "Luis Gómez", role: "pilot", email: "luis@ejemplo.com" },
        { full_name: "Marta Ruiz", role: "assistant" },
      ],
    });
    expect(FieldProjectSchema.safeParse(input).success).toBe(true);
  });
  test("fila con correo pero sin nombre: llega a Zod y se rechaza", () => {
    const fd = base();
    fd.append("staff_name", "");
    fd.append("staff_role", "pilot");
    fd.append("staff_email", "x@ejemplo.com");
    const { input } = readFieldProjectForm(fd);
    expect(FieldProjectSchema.safeParse(input).success).toBe(false);
  });
  test("sin personal adicional: lista vacía", () => {
    expect(readFieldProjectForm(base()).input).toMatchObject({ extra_staff: [] });
  });
});
