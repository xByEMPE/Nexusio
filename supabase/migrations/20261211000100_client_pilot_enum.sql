-- Rol de miembro de organización: piloto del cliente. Va en su propia migración porque un valor de enum
-- nuevo no se puede usar en la misma transacción que lo crea.
alter type public.org_member_role add value if not exists 'client_pilot';
