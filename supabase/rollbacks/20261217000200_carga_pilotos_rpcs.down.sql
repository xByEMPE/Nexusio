-- Revierte 20261217000200_carga_pilotos_rpcs.sql: solo quita funciones nuevas (nada previo se modificó).

drop function public.reopen_inspection_upload(uuid);
drop function public.desktop_close_inspection(uuid);
drop function public.desktop_save_position(uuid, double precision, double precision, text);
drop function public.desktop_open_inspection(uuid, uuid, uuid);
drop function public.desktop_project_turbines(uuid);
drop function public.desktop_projects();
drop function private.desktop_writable_inspection(uuid);
