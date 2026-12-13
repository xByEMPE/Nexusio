import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PasswordInput, passwordVisibility } from "./PasswordInput";

// El repo no tiene jsdom ni Testing Library: el estado inicial se prueba con
// el render de servidor y el alternado con la función pura que usa el botón.
describe("PasswordInput", () => {
  it("arranca oculta: type=password y el botón dice «Mostrar contraseña»", () => {
    const html = renderToStaticMarkup(<PasswordInput value="s3creta" readOnly />);
    expect(html).toMatch(/<input[^>]*type="password"/);
    expect(html).toMatch(/<input[^>]*value="s3creta"/);
    expect(html).toMatch(/<button[^>]*type="button"/);
    expect(html).toMatch(/<button[^>]*aria-label="Mostrar contraseña"/);
    expect(html).toMatch(/<button[^>]*aria-pressed="false"/);
  });

  it("pasa los props al <input> y no deja cambiar el type", () => {
    const props = { type: "email", autoComplete: "new-password", required: true } as unknown as Parameters<typeof PasswordInput>[0];
    const html = renderToStaticMarkup(<PasswordInput {...props} />);
    expect(html).toMatch(/<input[^>]*type="password"/);
    expect(html).toMatch(/<input[^>]*autoComplete="new-password"/i);
    expect(html).toMatch(/<input[^>]*required/);
  });

  it("al mostrarla pasa a type=text, «Ocultar contraseña» y aria-pressed=true", () => {
    expect(passwordVisibility(false)).toEqual({ type: "password", label: "Mostrar contraseña", pressed: false });
    expect(passwordVisibility(true)).toEqual({ type: "text", label: "Ocultar contraseña", pressed: true });
  });
});
