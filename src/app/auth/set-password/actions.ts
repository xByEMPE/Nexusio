"use server";

import { z } from "zod";
import { resolveActivationDestination } from "@/app/admin/login/actions";
import { APP_ONLY_PATH } from "@/lib/auth/access-rules";
import { inspectionsEnabled } from "@/lib/inspections/flag";
import { createSessionClient } from "@/services/supabase/server";

const PasswordSchema = z
  .string()
  .min(12, "Mínimo 12 caracteres.")
  .regex(/[a-z]/, "Incluye una minúscula.")
  .regex(/[A-Z]/, "Incluye una mayúscula.")
  .regex(/[0-9]/, "Incluye un dígito.")
  .regex(/[^a-zA-Z0-9]/, "Incluye un símbolo.");

type SetPasswordResult = { error: string } | { path: string };

/**
 * Guarda la contraseña (invitación o recuperación; ambas dejan una sesión) y devuelve el destino por rol.
 * Una cuenta solo de app (piloto de cliente) guarda su contraseña, cierra la sesión web y va a APP_ONLY_PATH.
 */
export async function setPassword(password: string): Promise<SetPasswordResult> {
  if (!inspectionsEnabled()) return { error: "Este acceso no está disponible." };
  const parsed = PasswordSchema.safeParse(password);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Contraseña no válida." };

  const sb = await createSessionClient();
  if (!sb) return { error: "El acceso no está configurado." };
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { error: "El enlace venció. Pide uno nuevo." };

  // Antes de cambiar nada: una cuenta inactiva o sin acceso cierra sesión y no fija contraseña.
  const dest = await resolveActivationDestination();
  if ("error" in dest) return { error: "Esta cuenta no tiene acceso." };

  const { error } = await sb.auth.updateUser({ password: parsed.data });
  if (error) return { error: "No se pudo guardar la contraseña. Inténtalo de nuevo." };
  if ("appOnly" in dest) {
    // El piloto usa solo la app de vuelo: no se queda con sesión en el portal web.
    await sb.auth.signOut();
    return { path: APP_ONLY_PATH };
  }
  return { path: dest.path };
}
