begin;
\ir helpers.psql
select plan(6);

select w ->> 'org_a' as org_a, w ->> 'project_a' as project_a, w ->> 'inspection_a' as insp_a,
  w ->> 'inspection_b' as insp_b, w ->> 'project_b' as project_b, w ->> 'asset_a' as asset_a, w ->> 'tech_a' as tech_a
from (select tests.make_world() as w) s \gset

select :'org_a' || '/' || :'project_a' || '/' || :'insp_a' as base_a \gset
select gen_random_uuid() as cid \gset

-- ---- Ingesta de un técnico (no admin): la foto _ID fija la fecha ----------------------------------------------
insert into storage.objects (bucket_id, name) values ('inspection-media', :'base_a' || '/captures/' || :'cid' || '/original.jpg');
select tests.login_as(:'tech_a');
select lives_ok(format($q$select public.ingest_manifest(%L::jsonb)$q$, jsonb_build_object(
    'manifest_version', 1, 'generated_at', '2026-11-11T10:00:00Z',
    'app', '{"name":"nexus-desktop","version":"0.2.0"}'::jsonb, 'project_id', :'project_a',
    'inspection', jsonb_build_object('id', :'insp_a', 'asset_id', :'asset_a', 'kind', 'wind_blade',
      'id_capture_id', :'cid'),
    'captures', jsonb_build_array(jsonb_build_object(
      'id', :'cid', 'sha256', repeat('9', 64), 'spectrum', 'rgb', 'file_name', 'DJI_0001_V_ID.JPG', 'sequence_index', 1,
      'captured_at', '2026-09-21T15:13:03Z',
      'paths', jsonb_build_object('original', :'base_a' || '/captures/' || :'cid' || '/original.jpg'),
      'width_px', 5280, 'height_px', 3956)),
    'mosaics', '[]'::jsonb, 'findings', '[]'::jsonb)),
  'técnico sube la foto _ID con fecha');
select tests.logout();
select is((select inspected_at from public.inspections where id = :'insp_a'), '2026-09-21T15:13:03Z'::timestamptz,
  'la inspección toma la fecha de su foto _ID');

-- ---- Foto _ID sin fecha: la fecha no se toca --------------------------------------------------------------------
update public.inspections set inspected_at = '2026-01-01T00:00:00Z' where id = :'insp_b';
insert into public.captures (id, project_id, inspection_id, spectrum, sha256, file_name, original_path, width_px, height_px)
values (gen_random_uuid(), :'project_b', :'insp_b', 'rgb', repeat('8', 64), 'id.jpg', 'o/id.jpg', 5280, 3956)
returning id as cid_b \gset
update public.inspections set id_capture_id = :'cid_b' where id = :'insp_b';
select is((select inspected_at from public.inspections where id = :'insp_b'), '2026-01-01T00:00:00Z'::timestamptz,
  'foto _ID sin fecha: inspected_at se conserva');

-- ---- Relleno de las existentes ------------------------------------------------------------------------------------
update public.captures set captured_at = '2026-09-22T10:00:00Z' where id = :'cid_b';
-- Simula una inspección vieja: la fecha quedó vacía aunque la foto _ID ya tiene fecha.
alter table public.inspections disable trigger inspections_date_from_id_capture;
update public.inspections set inspected_at = null where id in (:'insp_a', :'insp_b');
alter table public.inspections enable trigger inspections_date_from_id_capture;
select is(private.backfill_inspection_dates(), 2, 'el relleno corrige las dos inspecciones');
select is((select inspected_at from public.inspections where id = :'insp_b'), '2026-09-22T10:00:00Z'::timestamptz,
  'relleno: fecha de la foto _ID');
select is(private.backfill_inspection_dates(), 0, 'el relleno es idempotente');

select * from finish();
rollback;
