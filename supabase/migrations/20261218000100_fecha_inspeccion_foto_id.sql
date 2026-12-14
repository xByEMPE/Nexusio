-- La fecha de una inspección es la de su foto _ID (fecha EXIF de la captura, `captures.captured_at`).
-- El importador no manda `inspected_at`: sin esto la inspección queda sin fecha y la app muestra "null".
-- Corre al fijar o cambiar `id_capture_id` (ingest_manifest lo fija después de insertar las capturas). Si la foto
-- _ID no trae fecha, `inspected_at` se queda como estaba. Se ordena antes de inspections_field_data_guard (orden
-- alfabético de triggers), así que el guard ve el cambio: dentro de la ingesta (nexus.ingest = 'on') pasa.
create or replace function private.inspection_date_from_id_capture() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_at timestamptz;
begin
  if new.id_capture_id is null then return new; end if;
  select c.captured_at into v_at from public.captures c where c.id = new.id_capture_id;
  if v_at is not null then new.inspected_at := v_at; end if;
  return new;
end $$;
revoke execute on function private.inspection_date_from_id_capture() from public, anon, authenticated;

create trigger inspections_date_from_id_capture before insert or update of id_capture_id on public.inspections
  for each row execute function private.inspection_date_from_id_capture();

-- Inspecciones existentes: la fecha de su foto _ID. Es una función (sin permisos para nadie) para probarla en pgTAP.
create or replace function private.backfill_inspection_dates() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  update public.inspections i set inspected_at = c.captured_at
  from public.captures c
  where c.id = i.id_capture_id and c.captured_at is not null and i.inspected_at is distinct from c.captured_at;
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke execute on function private.backfill_inspection_dates() from public, anon, authenticated;

select private.backfill_inspection_dates();
