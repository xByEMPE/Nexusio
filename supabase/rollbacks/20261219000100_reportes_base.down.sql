-- Revierte 20261219000100_reportes_base.sql, en orden inverso. Nada previo se modificó: solo se quitan las piezas
-- nuevas (reportes guardados, registro de descargas, traducciones, diccionario y drones se pierden con sus tablas).
-- Los archivos del bucket inspection-reports se borran con él (son regenerables desde los datos de la inspección).

drop trigger translation_glossary_dirty on public.translation_glossary;
drop function public.report_access(uuid);
drop function private.can_download_report(uuid);
drop function private.mark_glossary_dirty();
drop table public.report_downloads;
drop table public.inspection_reports;
drop table public.finding_translations;
drop table public.report_settings;
drop table public.translation_glossary;
drop table public.drone_models;
-- En producción, vaciar antes el bucket con la API de Storage: el SQL solo borra las filas, no los archivos.
-- storage.protect_delete() exige este permiso explícito para borrar filas de Storage.
set storage.allow_delete_query = 'true';
delete from storage.objects where bucket_id = 'inspection-reports';
delete from storage.buckets where id = 'inspection-reports';
reset storage.allow_delete_query;
