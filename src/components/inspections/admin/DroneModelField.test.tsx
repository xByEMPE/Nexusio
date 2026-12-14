import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DRONE_MODEL_OTHER, DroneModelField, droneModelChoice, droneModelValue } from "./DroneModelField";

// El repo no tiene jsdom ni Testing Library: el estado inicial se prueba con el render de servidor y la lógica del
// campo (qué opción abre un valor guardado y qué valor se envía) con las funciones puras que usa el componente.
const OPTS = ["Matrice 4E", "Matrice 350 RTK + Zenmuse H30T"];

describe("droneModelChoice", () => {
  it("coincide tras normalizar: elige la opción del diccionario", () => {
    expect(droneModelChoice("dji matrice 4e", ["Matrice 4E"])).toEqual({ select: "Matrice 4E", other: "" });
  });
  it("sin coincidencia (aunque sea prefijo): va a «Otro»", () => {
    expect(droneModelChoice("Matrice 350 RTK", ["Matrice 350 RTK + Zenmuse H30T"])).toEqual({
      select: "__other__",
      other: "Matrice 350 RTK",
    });
  });
  it("valor de la lista: se elige esa opción, sin texto de «Otro»", () => {
    expect(droneModelChoice("Matrice 4E", OPTS)).toEqual({ select: "Matrice 4E", other: "" });
  });
  it("valor ajeno a la lista: abre «Otro» con ese texto", () => {
    expect(droneModelChoice("DJI Phantom 4", OPTS)).toEqual({ select: DRONE_MODEL_OTHER, other: "DJI Phantom 4" });
  });
  it("sin opciones en el diccionario: cualquier valor guardado abre «Otro» con su texto", () => {
    expect(droneModelChoice("Matrice 4E", [])).toEqual({ select: "__other__", other: "Matrice 4E" });
  });
  it("vacío o ausente: sin elegir", () => {
    expect(droneModelChoice(undefined, OPTS)).toEqual({ select: "", other: "" });
    expect(droneModelChoice(null, OPTS)).toEqual({ select: "", other: "" });
    expect(droneModelChoice("  ", OPTS)).toEqual({ select: "", other: "" });
  });
});

describe("droneModelValue", () => {
  it("de la lista se envía el nombre; con «Otro», el texto escrito", () => {
    expect(droneModelValue("Matrice 4E", "")).toBe("Matrice 4E");
    expect(droneModelValue(DRONE_MODEL_OTHER, "  Mi dron  ")).toBe("Mi dron");
    expect(droneModelValue("", "ignorado")).toBe("");
  });
});

describe("DroneModelField", () => {
  it("lista las opciones recibidas y «Otro»; un valor del diccionario queda elegido y sin campo de texto", () => {
    const html = renderToStaticMarkup(
      <DroneModelField name="drone_model" defaultValue="Matrice 4E" options={OPTS} />,
    );
    expect(html).toContain(">Matrice 350 RTK + Zenmuse H30T</option>");
    expect(html).toContain(">Otro</option>");
    expect(html).toMatch(/<option value="Matrice 4E" selected="">/);
    expect(html).toMatch(/<input type="hidden" name="drone_model" value="Matrice 4E"/);
    expect(html).not.toMatch(/<input[^>]*maxLength="120"/i);
    expect(html).not.toContain("no está en el diccionario");
  });

  it("«Otro»: valor ajeno muestra el texto (máx. 120), el aviso y lo envía en el campo oculto", () => {
    const html = renderToStaticMarkup(
      <DroneModelField name="default_drone_model" defaultValue="DJI Phantom 4" options={OPTS} />,
    );
    expect(html).toMatch(new RegExp(`<option value="${DRONE_MODEL_OTHER}" selected="">Otro</option>`));
    expect(html).toMatch(/<input[^>]*maxLength="120"[^>]*value="DJI Phantom 4"|<input[^>]*value="DJI Phantom 4"[^>]*maxLength="120"/i);
    expect(html).toMatch(/<input type="hidden" name="default_drone_model" value="DJI Phantom 4"/);
    expect(html).toContain(
      "Este dron no está en el diccionario: el reporte no mostrará su ficha técnica. Agrégalo en Reportes → Drones.",
    );
  });

  it("sin opciones: un valor guardado abre «Otro» y el campo oculto lo conserva", () => {
    const html = renderToStaticMarkup(<DroneModelField name="drone_model" defaultValue="Matrice 4E" options={[]} />);
    expect(html).toMatch(new RegExp(`<option value="${DRONE_MODEL_OTHER}" selected="">Otro</option>`));
    expect(html).toMatch(/<input[^>]*value="Matrice 4E"[^>]*maxLength="120"|<input[^>]*maxLength="120"[^>]*value="Matrice 4E"/i);
    expect(html).toMatch(/<input type="hidden" name="drone_model" value="Matrice 4E"/);
  });

  it("solo el campo oculto lleva el name", () => {
    const html = renderToStaticMarkup(<DroneModelField name="drone_model" defaultValue="Otro modelo" options={OPTS} />);
    expect(html.match(/name="/g)).toHaveLength(1);
  });
});
