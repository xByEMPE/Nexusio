import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DRONE_MODELS } from "@/lib/inspections/drone-models";
import { DRONE_MODEL_OTHER, DroneModelField, droneModelChoice, droneModelValue } from "./DroneModelField";

// El repo no tiene jsdom ni Testing Library: el estado inicial se prueba con el render de servidor y la lógica del
// campo (qué opción abre un valor guardado y qué valor se envía) con las funciones puras que usa el componente.
describe("DRONE_MODELS", () => {
  it("son los 10 modelos del catálogo de la app, en orden", () => {
    expect(DRONE_MODELS).toEqual([
      "Matrice 400",
      "Matrice 4E",
      "Matrice 4T",
      "Mavic 3E",
      "Mavic 3T",
      "Matrice 300 RTK",
      "Matrice 350 RTK",
      "Matrice 30",
      "Matrice 30T",
      "Matrice 5T",
    ]);
  });
});

describe("droneModelChoice", () => {
  it("valor de la lista: se elige esa opción, sin texto de «Otro»", () => {
    expect(droneModelChoice("Matrice 4E")).toEqual({ select: "Matrice 4E", other: "" });
  });
  it("valor ajeno a la lista: abre «Otro» con ese texto", () => {
    expect(droneModelChoice("DJI Phantom 4")).toEqual({ select: DRONE_MODEL_OTHER, other: "DJI Phantom 4" });
  });
  it("vacío o ausente: sin elegir", () => {
    expect(droneModelChoice(undefined)).toEqual({ select: "", other: "" });
    expect(droneModelChoice(null)).toEqual({ select: "", other: "" });
    expect(droneModelChoice("  ")).toEqual({ select: "", other: "" });
  });
});

describe("droneModelValue", () => {
  it("de la lista se envía el nombre; con «Otro», el texto escrito", () => {
    expect(droneModelValue("Matrice 30T", "")).toBe("Matrice 30T");
    expect(droneModelValue(DRONE_MODEL_OTHER, "  Mi dron  ")).toBe("Mi dron");
    expect(droneModelValue("", "ignorado")).toBe("");
  });
});

describe("DroneModelField", () => {
  it("lista los 10 modelos y «Otro»; un valor de la lista queda elegido y sin campo de texto", () => {
    const html = renderToStaticMarkup(<DroneModelField name="drone_model" defaultValue="Matrice 350 RTK" />);
    for (const m of DRONE_MODELS) expect(html).toContain(`>${m}</option>`);
    expect(html).toContain(">Otro</option>");
    expect(html).toMatch(/<option value="Matrice 350 RTK" selected="">/);
    expect(html).toMatch(/<input type="hidden" name="drone_model" value="Matrice 350 RTK"/);
    expect(html).not.toMatch(/<input[^>]*maxLength="120"/i);
  });

  it("«Otro»: un valor ajeno a la lista muestra el texto (máx. 120) y lo envía en el campo oculto", () => {
    const html = renderToStaticMarkup(<DroneModelField name="default_drone_model" defaultValue="DJI Phantom 4" />);
    expect(html).toMatch(new RegExp(`<option value="${DRONE_MODEL_OTHER}" selected="">Otro</option>`));
    expect(html).toMatch(/<input[^>]*maxLength="120"[^>]*value="DJI Phantom 4"|<input[^>]*value="DJI Phantom 4"[^>]*maxLength="120"/i);
    expect(html).toMatch(/<input type="hidden" name="default_drone_model" value="DJI Phantom 4"/);
  });

  it("solo el campo oculto lleva el name", () => {
    const html = renderToStaticMarkup(<DroneModelField name="drone_model" defaultValue="Otro modelo" />);
    expect(html.match(/name="/g)).toHaveLength(1);
  });
});
