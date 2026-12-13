begin;
\ir helpers.psql
select plan(32);

select w ->> 'org_a' as org_a, w ->> 'org_b' as org_b, w ->> 'site_a' as site_a, w ->> 'project_a' as project_a,
  w ->> 'project_b' as project_b, w ->> 'asset_a' as asset_a, w ->> 'inspection_a' as insp_a,
  w ->> 'inspection_b' as insp_b, w ->> 'capture_b' as cap_b, w ->> 'admin' as admin, w ->> 'tech_a' as tech_a
from (select tests.make_world() as w) s \gset

-- Utilidades locales (mismas que 07_ingest)
create or replace function tests.put_object(p_name text) returns void language sql as $$
  insert into storage.objects (bucket_id, name) values ('inspection-media', p_name);
$$;
create or replace function tests.cap(p_id uuid, p_sha text, p_base text) returns jsonb language sql as $$
  select jsonb_build_object(
    'id', p_id, 'sha256', p_sha, 'spectrum', 'rgb', 'file_name', p_id || '.jpg', 'sequence_index', 1,
    'paths', jsonb_build_object('original', p_base || '/captures/' || p_id || '/original.jpg'),
    'width_px', 5280, 'height_px', 3956,
    'gsd', jsonb_build_object('mm_px', 0.62, 'source', 'lrf', 'confidence', 'high'),
    'blade', jsonb_build_object('position', 'A', 'face', 'LE', 'radius_center_m', 30));
$$;
create or replace function tests.manifest(p_project uuid, p_insp uuid, p_asset uuid, p_caps jsonb, p_finds jsonb)
returns jsonb language sql as $$
  select jsonb_build_object(
    'manifest_version', 1, 'generated_at', '2026-11-11T10:00:00Z',
    'app', '{"name":"nexus-desktop","version":"0.1.0"}'::jsonb, 'project_id', p_project,
    'inspection', jsonb_build_object('id', p_insp, 'asset_id', p_asset, 'kind', 'wind_blade', 'pilot_name', 'Piloto'),
    'captures', p_caps, 'mosaics', '[]'::jsonb, 'findings', p_finds);
$$;
create or replace function tests.ingest_error(p jsonb) returns jsonb language plpgsql as $$
declare d text; m text; s text;
begin
  perform public.ingest_manifest(p);
  return null;
exception when others then
  get stacked diagnostics d = pg_exception_detail, m = message_text, s = returned_sqlstate;
  if s = '22023' and m = 'manifest_invalid' then
    return d::jsonb;
  end if;
  return jsonb_build_object('sqlstate', s, 'message', m);
end $$;
grant execute on all functions in schema tests to anon, authenticated;

-- Usuarios: piloto asignado, Gerente que ya no vuela; licencia B activa con 1 máquina
select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
select tests.create_user('mgr_nofly_a@w.test') as mgr_nofly_a \gset
select tests.add_member(:'org_a', :'mgr_nofly_a', 'client_manager');
update public.organization_members set flies = true where user_id = :'mgr_nofly_a';
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a'), (:'project_a', :'mgr_nofly_a');
update public.organization_members set flies = false where user_id = :'mgr_nofly_a';
insert into public.licenses (project_id, package, machines_total, max_controllers, status)
values (:'project_a', 'b_integral', 1, 2, 'active');
insert into public.assets (organization_id, site_id, kind, name) values (:'org_a', :'site_a', 'wind_turbine', 'WTG-02');
select id as asset_2 from public.assets where name = 'WTG-02' and site_id = :'site_a' \gset

-- inspection_a (turbina WTG-01) queda cerrada; el piloto abre la de WTG-02
select set_config('nexus.upload_closure', 'on', true);
update public.inspections set upload_closed_at = now() where id = :'insp_a';
select set_config('nexus.upload_closure', 'off', true);
select tests.login_as(:'pilot_a');
select public.desktop_open_inspection(:'project_a', :'asset_2') ->> 'id' as insp_p \gset
select tests.logout();
-- Inspección no de palas abierta (solar) y una inspección de palas en eliminación, ambas en project_a
insert into public.assets (organization_id, site_id, kind, name) values (:'org_a', :'site_a', 'wind_turbine', 'WTG-03');
select id as asset_3 from public.assets where name = 'WTG-03' and site_id = :'site_a' \gset
insert into public.inspections (project_id, asset_id, kind, status) values (:'project_a', :'asset_a', 'solar', 'captured')
returning id as insp_solar \gset
insert into public.inspections (project_id, asset_id, kind, status) values (:'project_a', :'asset_3', 'wind_blade', 'captured')
returning id as insp_del \gset
select set_config('nexus.deleting', 'on', true);
update public.inspections set deleting_at = now() where id = :'insp_del';
select set_config('nexus.deleting', 'off', true);
select :'org_a' || '/' || :'project_a' || '/' || :'insp_p' as base_p \gset
select :'org_a' || '/' || :'project_a' || '/' || :'insp_del' as base_del \gset
select :'org_a' || '/' || :'project_a' || '/' || :'insp_solar' as base_solar \gset
select :'org_a' || '/' || :'project_a' || '/' || :'insp_a' as base_a \gset
select gen_random_uuid() as c1, gen_random_uuid() as c2, gen_random_uuid() as f1 \gset

-- ---- Storage ---------------------------------------------------------------------------------------------------
select tests.login_as(:'pilot_a');
select lives_ok(format('insert into storage.objects (bucket_id, name, owner) values (''inspection-media'', %L, %L)',
  :'base_p' || '/x.jpg', :'pilot_a'), 'pilot_a sube a su inspección abierta');
select is(tests.affected(format('update storage.objects set metadata = ''{"v":2}'' where bucket_id = ''inspection-media'' and name = %L', :'base_p' || '/x.jpg')),
  1::bigint, 'piloto reescribe (upsert) un objeto de su inspección abierta: update');
select is((select count(*) from storage.objects where bucket_id = 'inspection-media' and name = :'base_p' || '/x.jpg'),
  1::bigint, 'piloto reescribe (upsert) un objeto de su inspección abierta: select lo ve');
select throws_ok(format('insert into storage.objects (bucket_id, name, owner) values (''inspection-media'', %L, %L)',
  :'base_a' || '/x.jpg', :'pilot_a'), '42501', null, 'piloto a inspección cerrada: 42501');
select throws_ok(format('insert into storage.objects (bucket_id, name, owner) values (''inspection-media'', %L, %L)',
  :'org_b' || '/' || :'project_b' || '/' || :'insp_b' || '/x.jpg', :'pilot_a'), '42501', null, 'piloto a project_b: 42501');
select set_config('storage.allow_delete_query', 'true', true);
select is(tests.affected(format('delete from storage.objects where bucket_id = ''inspection-media'' and name = %L', :'base_p' || '/x.jpg')),
  0::bigint, 'pilot_a no puede borrar');
select tests.login_as(:'tech_a');
select throws_ok(format('insert into storage.objects (bucket_id, name, owner) values (''inspection-media'', %L, %L)',
  :'base_a' || '/y.jpg', :'tech_a'), '42501', null, 'tech_a no sube a una inspección cerrada');
select lives_ok(format('insert into storage.objects (bucket_id, name, owner) values (''inspection-media'', %L, %L)',
  :'base_p' || '/y.jpg', :'tech_a'), 'tech_a sigue subiendo a una inspección abierta');
select tests.login_as(:'admin');
select throws_ok(format('insert into storage.objects (bucket_id, name, owner) values (''inspection-media'', %L, %L)',
  :'base_a' || '/z.jpg', :'admin'), '42501', null, 'admin tampoco sube a una inspección cerrada');
select tests.logout();
update public.licenses set status = 'suspended' where project_id = :'project_a';
select tests.login_as(:'pilot_a');
select throws_ok(format('insert into storage.objects (bucket_id, name, owner) values (''inspection-media'', %L, %L)',
  :'base_p' || '/w.jpg', :'pilot_a'), '42501', null, 'piloto con licencia suspendida: storage 42501');
select tests.logout();
update public.licenses set status = 'active' where project_id = :'project_a';
select tests.login_as(:'pilot_a');
select throws_ok(format('insert into storage.objects (bucket_id, name, owner) values (''inspection-media'', %L, %L)',
  :'base_del' || '/x.jpg', :'pilot_a'), '42501', null, 'piloto a inspección en eliminación: storage 42501');
select throws_ok(format('insert into storage.objects (bucket_id, name, owner) values (''inspection-media'', %L, %L)',
  :'base_solar' || '/x.jpg', :'pilot_a'), '42501', null, 'piloto a inspección que no es de palas: storage 42501');
select tests.logout();

-- ---- Ingesta ---------------------------------------------------------------------------------------------------
select tests.put_object(:'base_p' || '/captures/' || :'c1' || '/original.jpg');
select tests.put_object(:'base_p' || '/captures/' || :'c2' || '/original.jpg');
select tests.put_object(:'base_a' || '/captures/' || :'c2' || '/original.jpg');
select tests.put_object(:'base_p' || '/captures/' || :'cap_b' || '/original.jpg');
select tests.put_object(:'base_del' || '/captures/' || :'c2' || '/original.jpg');
select tests.put_object(:'base_solar' || '/captures/' || :'c2' || '/original.jpg');
-- La inspección de project_b queda cerrada: su estado no debe revelarse a un piloto de project_a
select set_config('nexus.upload_closure', 'on', true);
update public.inspections set upload_closed_at = now() where id = :'insp_b';
select set_config('nexus.upload_closure', 'off', true);
select is((select count(*) from public.license_usages where project_id = :'project_a' and asset_id = :'asset_2'),
  0::bigint, 'antes de la ingesta del piloto no hay uso de la turbina');

select tests.login_as(:'pilot_a');
-- findings: no
select is(tests.ingest_error(tests.manifest(:'project_a', :'insp_p', :'asset_2',
    jsonb_build_array(tests.cap(:'c1'::uuid, repeat('1', 64), :'base_p')),
    jsonb_build_array(jsonb_build_object('id', :'f1'::uuid, 'capture_id', :'c1'::uuid, 'type_code', 'erosion_le', 'severity', 3,
      'region', '{"type":"box","points":[[0.4,0.2],[0.5,0.3]]}'::jsonb, 'source', 'manual')))),
  '[{"path":"/findings","code":"not_allowed"}]'::jsonb, 'piloto con findings: 22023 manifest_invalid en /findings');
-- id de otro proyecto
select ok(tests.ingest_error(tests.manifest(:'project_a', :'insp_p', :'asset_2',
    jsonb_build_array(tests.cap(:'cap_b'::uuid, repeat('9', 64), :'base_p')), '[]'::jsonb))
  @> '[{"path":"/captures/0/id","code":"foreign_id"}]'::jsonb, 'id de capture_b (otro proyecto): foreign_id');
-- en eliminación y que no es de palas
select is(tests.ingest_error(tests.manifest(:'project_a', :'insp_del', :'asset_3',
    jsonb_build_array(tests.cap(:'c2'::uuid, repeat('3', 64), :'base_del')), '[]'::jsonb)),
  '[{"path":"/inspection/id","code":"inspection_deleting"}]'::jsonb, 'piloto, inspección en eliminación: inspection_deleting');
select is(tests.ingest_error(jsonb_set(tests.manifest(:'project_a', :'insp_solar', :'asset_a',
    jsonb_build_array(tests.cap(:'c2'::uuid, repeat('4', 64), :'base_solar')), '[]'::jsonb), '{inspection,kind}', '"solar"')),
  '[{"path":"/inspection/kind","code":"not_allowed"}]'::jsonb, 'piloto, inspección que no es de palas: rechazada');
-- inspección de otro proyecto (cerrada): forbidden_project, sin revelar su estado
select ok(tests.ingest_error(tests.manifest(:'project_a', :'insp_b', :'asset_a',
    jsonb_build_array(tests.cap(:'c2'::uuid, repeat('5', 64), :'base_p')), '[]'::jsonb))
  @> '[{"path":"/inspection/id","code":"forbidden_project"}]'::jsonb, 'inspección de project_b en manifiesto de project_a: forbidden_project');
-- cerrada
select is(tests.ingest_error(tests.manifest(:'project_a', :'insp_a', :'asset_a',
    jsonb_build_array(tests.cap(:'c2'::uuid, repeat('2', 64), :'base_a')), '[]'::jsonb)),
  '{"sqlstate":"P0001","message":"inspection_closed"}'::jsonb, 'piloto, inspección cerrada: P0001 inspection_closed');
-- válido
select lives_ok(format('select public.ingest_manifest(%L::jsonb)', tests.manifest(:'project_a', :'insp_p', :'asset_2',
    jsonb_build_array(tests.cap(:'c1'::uuid, repeat('1', 64), :'base_p')), '[]'::jsonb)::text),
  'pilot_a ingiere un manifiesto válido');
select tests.login_as(:'mgr_nofly_a');
select is(tests.ingest_error(tests.manifest(:'project_a', :'insp_p', :'asset_2',
    jsonb_build_array(tests.cap(:'c2'::uuid, repeat('2', 64), :'base_p')), '[]'::jsonb)),
  '[{"path":"/project_id","code":"forbidden_project"}]'::jsonb, 'mgr_nofly_a: rechazado como hoy (forbidden_project)');
select tests.logout();

select is((select status::text from public.inspections where id = :'insp_p'), 'in_review', 'la inspección queda in_review');
select is((select count(*) from public.captures where inspection_id = :'insp_p'), 1::bigint, 'se guardó la captura del piloto');
select is((select count(*) from public.license_usages where project_id = :'project_a' and asset_id = :'asset_2' and state = 'confirmed'),
  1::bigint, 'el trigger de licencia confirmó el uso de la turbina');
select is((select count(*) from public.findings where inspection_id = :'insp_p'), 0::bigint, 'el piloto no guardó daños');
select is((select approved_by is null and approved_at is null from public.inspections where id = :'insp_p'), true,
  'el piloto no toca los campos de aprobación');

-- licencia suspendida
update public.licenses set status = 'suspended' where project_id = :'project_a';
select tests.login_as(:'pilot_a');
select is(tests.ingest_error(tests.manifest(:'project_a', :'insp_p', :'asset_2',
    jsonb_build_array(tests.cap(:'c2'::uuid, repeat('2', 64), :'base_p')), '[]'::jsonb)),
  '{"sqlstate":"42501","message":"not_allowed"}'::jsonb, 'piloto con licencia suspendida: ingest 42501');
select tests.logout();
update public.licenses set status = 'active' where project_id = :'project_a';

-- aprobada / en eliminación (piloto)
select tests.logout();
update public.inspections set status = 'approved' where id = :'insp_p';
select tests.login_as(:'pilot_a');
select is(tests.ingest_error(tests.manifest(:'project_a', :'insp_p', :'asset_2',
    jsonb_build_array(tests.cap(:'c1'::uuid, repeat('1', 64), :'base_p')), '[]'::jsonb)),
  '[{"path":"/inspection/id","code":"inspection_locked"}]'::jsonb, 'piloto, inspección aprobada: inspection_locked');
select throws_ok(format('insert into storage.objects (bucket_id, name, owner) values (''inspection-media'', %L, %L)',
  :'base_p' || '/a.jpg', :'pilot_a'), '42501', null, 'piloto a inspección aprobada: storage 42501');
select tests.logout();
update public.inspections set status = 'in_review' where id = :'insp_p';

-- personal
select tests.login_as(:'tech_a');
select is(tests.ingest_error(tests.manifest(:'project_a', :'insp_a', :'asset_a',
    jsonb_build_array(tests.cap(:'c2'::uuid, repeat('2', 64), :'base_a')), '[]'::jsonb)),
  '{"sqlstate":"P0001","message":"inspection_closed"}'::jsonb, 'tech_a, inspección cerrada: P0001 inspection_closed');
select lives_ok(format('select public.ingest_manifest(%L::jsonb)', tests.manifest(:'project_a', :'insp_p', :'asset_2',
    jsonb_build_array(tests.cap(:'c2'::uuid, repeat('2', 64), :'base_p')), '[]'::jsonb)::text),
  'tech_a sigue ingiriendo como antes');
select tests.login_as(:'admin');
select is(tests.ingest_error(tests.manifest(:'project_a', :'insp_a', :'asset_a',
    jsonb_build_array(tests.cap(:'c2'::uuid, repeat('2', 64), :'base_a')), '[]'::jsonb)),
  '{"sqlstate":"P0001","message":"inspection_closed"}'::jsonb, 'admin, inspección cerrada: P0001 inspection_closed');
select tests.logout();

select * from finish();
rollback;
