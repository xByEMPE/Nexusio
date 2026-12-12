-- Postgres no permite eliminar un valor de un enum: 'client_pilot' se queda en org_member_role.
-- Sin las funciones de 20261211000200 el valor no concede ningún acceso; basta revertir esa migración.
select 1;
