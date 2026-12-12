import "server-only";
import { redirect } from "next/navigation";
import type { User } from "@supabase/supabase-js";
import { createSessionClient } from "@/services/supabase/server";

/** Correos autorizados para el panel, desde ADMIN_EMAILS (separados por coma). */
export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminEmail(email: string | undefined | null): boolean {
  return Boolean(email) && adminEmails().includes(email!.toLowerCase());
}

/**
 * Exige un usuario con sesión válida y correo autorizado. Se llama al inicio
 * de cada página y acción del panel: no se confía solo en el proxy.
 * `sessionUser`: usuario ya leído de la sesión en esta misma petición (p. ej. por `getViewer`),
 * para no volver a consultar Auth.
 */
export async function requireAdmin(sessionUser?: User | null): Promise<User> {
  const supabase = await createSessionClient();
  if (!supabase) redirect("/admin/login?error=config");

  const user = sessionUser ?? (await supabase.auth.getUser()).data.user;
  if (!user) redirect("/admin/login");

  if (!isAdminEmail(user.email)) {
    await supabase.auth.signOut();
    redirect("/admin/login?error=forbidden");
  }
  return user;
}
