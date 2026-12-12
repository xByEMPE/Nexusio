import { ActionForm } from "@/components/inspections/admin/ActionForm";
import { resendAccess, setUserActive } from "@/app/admin/_actions/users";

/** «Activar» / «Desactivar» una cuenta. */
export function ToggleActive({ userId, active }: { userId: string; active: boolean }) {
  return (
    <ActionForm
      action={setUserActive}
      submitLabel={active ? "Desactivar" : "Activar"}
      successMessage="Cuenta actualizada."
      variant="secondary"
      inline
    >
      <input type="hidden" name="user_id" value={userId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
    </ActionForm>
  );
}

/** «Reenviar acceso»: invitación o recuperación de contraseña, según el estado de la cuenta. */
export function ResendAccess({ userId }: { userId: string }) {
  return (
    <ActionForm action={resendAccess} submitLabel="Reenviar acceso" variant="secondary" inline>
      <input type="hidden" name="user_id" value={userId} />
    </ActionForm>
  );
}

/** Acciones de fila de una cuenta: reenviar acceso (si está activa) y activar o desactivar. */
export function UserRowActions({ userId, active }: { userId: string; active: boolean }) {
  return (
    <>
      {active && <ResendAccess userId={userId} />}
      <ToggleActive userId={userId} active={active} />
    </>
  );
}
