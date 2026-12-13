"use client";

import { useState, type InputHTMLAttributes, type MouseEvent } from "react";
import { TextInput } from "@/components/assessment/fields";
import { cn } from "@/lib/cn";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { invalid?: boolean };

/** Estado del campo y del botón según si la contraseña está a la vista. */
export function passwordVisibility(visible: boolean) {
  return visible
    ? ({ type: "text", label: "Ocultar contraseña", pressed: true } as const)
    : ({ type: "password", label: "Mostrar contraseña", pressed: false } as const);
}

/**
 * Campo de contraseña con botón de ojo para ver u ocultar lo escrito.
 * Cambiar el `type` reutiliza el mismo <input>, así que el valor no se pierde;
 * el clic con mouse no le quita el foco al campo.
 */
export function PasswordInput({ className, ...props }: Props) {
  const [visible, setVisible] = useState(false);
  const state = passwordVisibility(visible);

  // Sin esto el botón se llevaría el foco del campo al hacer clic.
  const keepFocus = (e: MouseEvent<HTMLButtonElement>) => e.preventDefault();

  return (
    <div className="relative">
      <TextInput {...props} type={state.type} className={cn("pr-12", className)} />
      <button
        type="button"
        aria-label={state.label}
        aria-pressed={state.pressed}
        title={state.label}
        onMouseDown={keepFocus}
        onClick={() => setVisible((v) => !v)}
        className="absolute inset-y-0 right-0 grid w-11 place-items-center text-foreground-muted transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent-primary/50"
      >
        <EyeIcon crossed={visible} />
      </button>
    </div>
  );
}

function EyeIcon({ crossed }: { crossed: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
      {crossed && <path d="M3 3l18 18" />}
    </svg>
  );
}
