begin;
\ir helpers.psql
select plan(13);

select w ->> 'project_a' as project_a, w ->> 'inspection_a' as insp_a, w ->> 'asset_a' as asset_a,
  w ->> 'org_a' as org_a, w ->> 'tech_a' as tech_a
from (select tests.make_world() as w) s \gset

create or replace function tests.put_object(p_name text) returns void language sql as $$
  insert into storage.objects (bucket_id, name) values ('inspection-media', p_name);
$$;

create or replace function tests.cap(p_id uuid, p_sha text, p_base text, p_blade jsonb) returns jsonb
language sql as $$
  select jsonb_build_object(
    'id', p_id, 'sha256', p_sha, 'spectrum', 'rgb', 'file_name', p_id || '.jpg', 'sequence_index', 1,
    'paths', jsonb_build_object('original', p_base || '/captures/' || p_id || '/original.jpg'),
    'width_px', 5280, 'height_px', 3956,
    'gsd', jsonb_build_object('mm_px', 0.62, 'source', 'lrf', 'confidence', 'high'),
    'blade', jsonb_build_object('position', 'A', 'face', 'LE', 'radius_center_m', 30) || p_blade);
$$;

create or replace function tests.manifest(p_project uuid, p_insp uuid, p_asset uuid, p_caps jsonb, p_method text default null)
returns jsonb language sql as $$
  select jsonb_build_object(
    'manifest_version', 1, 'generated_at', '2026-12-21T10:00:00Z',
    'app', '{"name":"nexus-desktop","version":"0.2.0"}'::jsonb,
    'project_id', p_project,
    'inspection', jsonb_build_object('id', p_insp, 'asset_id', p_asset, 'kind', 'wind_blade', 'pilot_name', 'Piloto')
      || case when p_method is null then '{}'::jsonb else jsonb_build_object('method', p_method) end,
    'captures', p_caps, 'mosaics', '[]'::jsonb, 'findings', '[]'::jsonb);
$$;
grant execute on all functions in schema tests to anon, authenticated;

select :'org_a' || '/' || :'project_a' || '/' || :'insp_a' as base_a \gset
select gen_random_uuid() as c1, gen_random_uuid() as c2 \gset
select tests.put_object(:'base_a' || '/captures/' || c || '/original.jpg') from unnest(array[:'c1', :'c2']::text[]) c;

-- Standard: sin los campos nuevos todo queda en null
select tests.manifest(:'project_a', :'insp_a', :'asset_a',
  jsonb_build_array(tests.cap(:'c1', repeat('1', 64), :'base_a', '{}'))) as m_std \gset
select tests.login_as(:'tech_a');
select lives_ok(format('select public.ingest_manifest(%L::jsonb)', :'m_std'), 'ingesta Standard sin campos nuevos');
select ok((select method is null from public.inspections where id = :'insp_a'), 'Standard: method null');
select ok((select axis_image_deg is null and axis_view_deg is null and focal_px is null
  and radius_confidence is null and axis_confidence is null from public.blade_captures where capture_id = :'c1'),
  'Standard: columnas de eje en null');

-- Single Stop: los guarda
select tests.manifest(:'project_a', :'insp_a', :'asset_a',
  jsonb_build_array(tests.cap(:'c1', repeat('1', 64), :'base_a', jsonb_build_object(
    'axis_image_deg', 111, 'axis_view_deg', 86, 'focal_px', 9000,
    'radius_confidence', 'high', 'axis_confidence', 'low'))), 'single_stop') as m_ss \gset
select lives_ok(format('select public.ingest_manifest(%L::jsonb)', :'m_ss'), 'ingesta Single Stop');
select is((select method from public.inspections where id = :'insp_a'), 'single_stop', 'inspections.method guardado');
select ok((select axis_image_deg = 111 and axis_view_deg = 86 and focal_px = 9000
  and radius_confidence = 'high' and axis_confidence = 'low' from public.blade_captures where capture_id = :'c1'),
  'blade_captures guarda eje, focal y confianzas');

-- Reingesta sin method no lo borra
select lives_ok(format('select public.ingest_manifest(%L::jsonb)', :'m_std'), 'reingesta sin method');
select is((select method from public.inspections where id = :'insp_a'), 'single_stop', 'method se conserva');

-- Checks
select throws_ok(format('select public.ingest_manifest(%L::jsonb)', tests.manifest(:'project_a'::uuid, :'insp_a'::uuid,
  :'asset_a'::uuid, jsonb_build_array(tests.cap(:'c1'::uuid, repeat('1', 64), :'base_a', '{"axis_view_deg":0}'::jsonb)))),
  '23514', null, 'axis_view_deg = 0 viola el check');
select throws_ok(format('select public.ingest_manifest(%L::jsonb)', tests.manifest(:'project_a'::uuid, :'insp_a'::uuid,
  :'asset_a'::uuid, jsonb_build_array(tests.cap(:'c1'::uuid, repeat('1', 64), :'base_a', '{}'::jsonb)), 'otro')),
  '23514', null, 'method = otro viola el check');
select throws_ok(format('select public.ingest_manifest(%L::jsonb)', tests.manifest(:'project_a'::uuid, :'insp_a'::uuid,
  :'asset_a'::uuid, jsonb_build_array(tests.cap(:'c1'::uuid, repeat('1', 64), :'base_a', '{"focal_px":0}'::jsonb)))),
  '23514', null, 'focal_px = 0 viola el check');

-- Edición manual del radio marca corrección
select tests.logout();
select id as t_crack from public.finding_types where code = 'crack' \gset
insert into public.findings (project_id, inspection_id, capture_id, type_id, severity, region)
  values (:'project_a', :'insp_a', :'c1', :'t_crack', 3, '{"type":"box","points":[[0.1,0.1],[0.2,0.2]]}')
  returning id as f_a \gset
select tests.login_as(:'tech_a');
select lives_ok(format('update public.findings set radius_start_m = 12.5, radius_end_m = 13 where id = %L', :'f_a'),
  'tech_a edita el radio');
select ok((select corrected_at is not null and corrected_by = :'tech_a'::uuid from public.findings where id = :'f_a'),
  'cambiar radius_start_m/radius_end_m marca corrected_at/by');

select * from finish();
rollback;
