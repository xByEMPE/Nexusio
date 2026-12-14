-- Revierte 20261218000100_fecha_inspeccion_foto_id.sql: quita el trigger y las dos funciones.
-- Las fechas que el backfill ya escribió en inspections.inspected_at se quedan (no hay valor previo guardado;
-- antes eran null o una fecha distinta que no se conserva).
drop trigger if exists inspections_date_from_id_capture on public.inspections;
drop function if exists private.inspection_date_from_id_capture();
drop function if exists private.backfill_inspection_dates();
