-- Revierte 20261217000100_carga_pilotos_base.sql, en orden inverso. Nada previo se modificó: solo se quitan
-- las piezas nuevas (el cierre de carga de las inspecciones se pierde con sus columnas).

drop function public.set_turbine_required_blades(uuid, uuid, text[]);
drop function private.required_blades(uuid, uuid);
drop table public.project_turbine_blades;
drop function private.can_upload_project(uuid);
drop function private.can_pilot_upload(uuid);
drop function private.inspection_upload_closed(uuid);
drop trigger inspections_upload_closure_guard on public.inspections;
drop function private.guard_upload_closure();
drop function private.backfill_upload_closure();
alter table public.inspections drop column upload_closed_by, drop column upload_closed_at;
