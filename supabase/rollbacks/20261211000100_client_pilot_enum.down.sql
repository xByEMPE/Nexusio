-- Postgres no permite eliminar un valor de un enum: 'client_pilot' se queda en org_member_role.
-- Revertir antes 20261211000200: su rollback borra las membresías client_pilot (con las funciones antiguas
-- un miembro con ese valor leería como cliente completo).
select 1;
