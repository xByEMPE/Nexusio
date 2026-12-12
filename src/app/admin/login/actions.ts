"use server";

import { isAdminEmail } from "@/lib/admin-auth";
import { getViewer, homePathFor, isAppOnlyAccount } from "@/lib/auth/viewer";
import { inspectionsEnabled } from "@/lib/inspections/flag";
import { createSessionClient } from "@/services/supabase/server";

async function signOutSession(): Promise<void> {
  const sb = await createSessionClient();
  await sb?.auth.signOut();
}

/** Destino tras iniciar sesión; si la cuenta no tiene acceso, cierra la sesión. */
export async function resolveLoginDestination(): Promise<{ path: string } | { error: "forbidden" }> {
  const viewer = await getViewer();
  const path = viewer
    ? homePathFor({ ...viewer, isAdminEmail: isAdminEmail(viewer.user.email) }, inspectionsEnabled())
    : null;
  if (!path) {
    await signOutSession();
    return { error: "forbidden" };
  }
  return { path };
}

/**
 * Como resolveLoginDestination, pero para activar la cuenta o fijar contraseña (invitación o recuperación):
 * una cuenta solo de app (piloto de cliente) también puede hacerlo aunque no entre al portal, y recibe
 * `{ appOnly: true }` sin cerrar la sesión. Cualquier otra cuenta sin acceso cierra la sesión.
 */
export async function resolveActivationDestination(): Promise<
  { path: string } | { appOnly: true } | { error: "forbidden" }
> {
  const viewer = await getViewer();
  if (viewer) {
    const enabled = inspectionsEnabled();
    const path = homePathFor({ ...viewer, isAdminEmail: isAdminEmail(viewer.user.email) }, enabled);
    if (path) return { path };
    if (enabled && isAppOnlyAccount(viewer)) return { appOnly: true };
  }
  await signOutSession();
  return { error: "forbidden" };
}
