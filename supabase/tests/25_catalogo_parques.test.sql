begin;
\ir helpers.psql
select plan(49);

select w ->> 'org_a' as org_a, w ->> 'org_b' as org_b, w ->> 'project_a' as project_a, w ->> 'project_b' as project_b,
  w ->> 'site_a' as site_a, w ->> 'site_b' as site_b, w ->> 'asset_a' as asset_a, w ->> 'asset_b' as asset_b,
  w ->> 'admin' as admin, w ->> 'tech_a' as tech_a, w ->> 'tech_b' as tech_b, w ->> 'service_a' as service_a,
  w ->> 'mgr_a' as mgr_a, w ->> 'mgr_b' as mgr_b
from (select tests.make_world() as w) s \gset
select id as t_crack from public.finding_types where code = 'crack' \gset

-- Mundo (como postgres): organización catálogo con el parque P (dos turbinas) y el parque Q (no ligado),
-- y el parque S (catálogo) para el caso de un parque desligado después de inspeccionar.
insert into public.organizations (name, slug) values ('NEXUS', 'nexus-01') returning id as org_cat \gset
insert into public.sites (organization_id, kind, name) values (:'org_cat', 'wind_farm', 'Parque P') returning id as site_p \gset
insert into public.sites (organization_id, kind, name) values (:'org_cat', 'wind_farm', 'Parque Q') returning id as site_q \gset
insert into public.sites (organization_id, kind, name) values (:'org_cat', 'wind_farm', 'Parque S') returning id as site_s \gset
insert into public.assets (organization_id, site_id, kind, name) values (:'org_cat', :'site_p', 'wind_turbine', 'P-01') returning id as asset_p1 \gset
insert into public.assets (organization_id, site_id, kind, name) values (:'org_cat', :'site_p', 'wind_turbine', 'P-02') returning id as asset_p2 \gset
insert into public.assets (organization_id, site_id, kind, name) values (:'org_cat', :'site_q', 'wind_turbine', 'Q-01') returning id as asset_q1 \gset
insert into public.assets (organization_id, site_id, kind, name) values (:'org_cat', :'site_s', 'wind_turbine', 'S-01') returning id as asset_s1 \gset
insert into public.wind_turbine_specs (asset_id, manufacturer, model, blade_length_m) values
  (:'asset_p1', 'Vestas', 'V112', 54.6), (:'asset_p2', 'Vestas', 'V112', 54.6),
  (:'asset_q1', 'Vestas', 'V112', 54.6), (:'asset_s1', 'Vestas', 'V112', 54.6);
-- Parque viejo de A sin ligar a ningún proyecto
insert into public.sites (organization_id, kind, name) values (:'org_a', 'wind_farm', 'Parque A suelto') returning id as site_a_loose \gset

-- 1. catalog_org_id
select is(private.catalog_org_id()::text, :'org_cat', 'catalog_org_id: la organización nexus-01');

-- 2. project_sites: catálogo en proyectos de dos clientes, parque del mismo cliente sí, de un tercero no
select lives_ok(format('insert into public.project_sites (project_id, site_id) values (%L, %L)', :'project_a', :'site_p'),
  'parque del catálogo ligado al proyecto de A');
select lives_ok(format('insert into public.project_sites (project_id, site_id) values (%L, %L)', :'project_b', :'site_p'),
  'el mismo parque del catálogo ligado al proyecto de B');
insert into public.sites (organization_id, kind, name) values (:'org_a', 'wind_farm', 'Parque A viejo') returning id as site_a_old \gset
select lives_ok(format('insert into public.project_sites (project_id, site_id) values (%L, %L)', :'project_a', :'site_a_old'),
  'parque del mismo cliente (datos viejos) se liga');
select throws_ok(format('insert into public.project_sites (project_id, site_id) values (%L, %L)', :'project_a', :'site_b'),
  'P0001', 'el parque debe ser del catálogo o de la organización del proyecto', 'parque de otro cliente: rechazado');
select throws_ok(format('update public.project_sites set site_id = %L where project_id = %L and site_id = %L',
    :'site_b', :'project_a', :'site_a_old'),
  'P0001', 'el parque debe ser del catálogo o de la organización del proyecto', 'cambiar a un parque de otro cliente: rechazado');

-- 3. inspections: el activo debe estar en un parque ligado al proyecto
insert into public.inspections (project_id, asset_id, kind) values (:'project_a', :'asset_p1', 'wind_blade')
  returning id as insp_a_p \gset
select pass('inspección con activo de un parque del catálogo ligado');
select throws_ok(format('insert into public.inspections (project_id, asset_id, kind) values (%L, %L, %L)',
    :'project_a', :'asset_q1', 'wind_blade'),
  'P0001', 'el activo debe estar en un parque ligado al proyecto', 'activo de un parque del catálogo no ligado: rechazado');
select throws_ok(format('insert into public.inspections (project_id, asset_id, kind) values (%L, %L, %L)',
    :'project_a', :'asset_b', 'wind_blade'),
  'P0001', 'el activo debe estar en un parque ligado al proyecto', 'activo de otro cliente: rechazado');
select throws_ok(format('update public.inspections set asset_id = %L where id = %L', :'asset_q1', :'insp_a_p'),
  'P0001', 'el activo debe estar en un parque ligado al proyecto', 'cambiar a un activo de un parque no ligado: rechazado');
select lives_ok(format('update public.inspections set asset_id = %L where id = %L', :'asset_p2', :'insp_a_p'),
  'cambiar a otro activo de un parque ligado: aceptado');

-- Parque S ligado, inspeccionado y desligado después: la inspección vieja sigue editándose
insert into public.project_sites (project_id, site_id) values (:'project_a', :'site_s');
insert into public.inspections (project_id, asset_id, kind) values (:'project_a', :'asset_s1', 'wind_blade')
  returning id as insp_s \gset
delete from public.project_sites where project_id = :'project_a' and site_id = :'site_s';
select lives_ok(format('update public.inspections set status = %L where id = %L', 'captured', :'insp_s'),
  'parque desligado: cambiar el estado de la inspección vieja funciona');
select is((select status::text from public.inspections where id = :'insp_s'), 'captured', 'parque desligado: estado guardado');
select lives_ok(format('update public.inspections set notes = %L, blade_length_m = 54.6 where id = %L', 'nota', :'insp_s'),
  'parque desligado: editar datos de la inspección vieja funciona');

-- 4. Cross-client: P en A (project_a) y en B (project_b); una inspección aprobada en cada uno sobre P-02,
-- con su foto y un daño confirmado.
insert into public.inspections (project_id, asset_id, kind) values (:'project_b', :'asset_p2', 'wind_blade')
  returning id as insp_b_p \gset
insert into public.captures (project_id, inspection_id, spectrum, sha256, file_name, original_path, width_px, height_px)
  values (:'project_a', :'insp_a_p', 'rgb', repeat('d', 64), 'pa.jpg', 'o/pa.jpg', 5280, 3956) returning id as cap_a_p \gset
insert into public.captures (project_id, inspection_id, spectrum, sha256, file_name, original_path, width_px, height_px)
  values (:'project_b', :'insp_b_p', 'rgb', repeat('e', 64), 'pb.jpg', 'o/pb.jpg', 5280, 3956) returning id as cap_b_p \gset
insert into public.findings (project_id, inspection_id, capture_id, type_id, severity, region, status)
  values (:'project_a', :'insp_a_p', :'cap_a_p', :'t_crack', 3, '{"type":"box","points":[[0.1,0.1],[0.2,0.2]]}', 'confirmed');
insert into public.findings (project_id, inspection_id, capture_id, type_id, severity, region, status)
  values (:'project_b', :'insp_b_p', :'cap_b_p', :'t_crack', 3, '{"type":"box","points":[[0.1,0.1],[0.2,0.2]]}', 'confirmed');
update public.inspections set status = 'approved' where id in (:'insp_a_p', :'insp_b_p');

select tests.login_as(:'mgr_a');
select is((select count(*) from public.inspections where asset_id = :'asset_p2'), 1::bigint, 'mgr_a: una inspección sobre P-02');
select is((select id::text from public.inspections where asset_id = :'asset_p2'), :'insp_a_p', 'mgr_a: la de su proyecto');
select is((select count(*) from public.captures where project_id = :'project_b'), 0::bigint, 'mgr_a: fotos de B no');
select is((select count(*) from public.findings where project_id = :'project_b'), 0::bigint, 'mgr_a: daños de B no');
select is((select count(*) from public.findings where inspection_id = :'insp_a_p'), 1::bigint, 'mgr_a: su daño sí');
select is((select count(*) from public.sites where id = :'site_p'), 1::bigint, 'mgr_a: lee el parque P (client_reads_site)');
select is((select count(*) from public.assets where site_id = :'site_p'), 2::bigint, 'mgr_a: lee las turbinas de P');
select is((select count(*) from public.sites where id = :'site_q'), 0::bigint, 'mgr_a: no lee el parque Q');

select tests.login_as(:'mgr_b');
select is((select count(*) from public.inspections where asset_id = :'asset_p2'), 1::bigint, 'mgr_b: una inspección sobre P-02');
select is((select id::text from public.inspections where asset_id = :'asset_p2'), :'insp_b_p', 'mgr_b: la de su proyecto');
select is((select count(*) from public.captures where project_id = :'project_a'), 0::bigint, 'mgr_b: fotos de A no');
select is((select count(*) from public.findings where project_id = :'project_a'), 0::bigint, 'mgr_b: daños de A no');
select is((select count(*) from public.sites where id = :'site_p'), 1::bigint, 'mgr_b: lee el parque P');
select tests.logout();

-- 5. Lectura del personal por proyecto
select tests.login_as(:'tech_a');
select ok(private.is_crew_of_site(:'site_p'), 'is_crew_of_site: tech_a en P');
select ok(not private.is_crew_of_site(:'site_q'), 'is_crew_of_site: tech_a no en Q');
select is((select count(*) from public.sites where id = :'site_p'), 1::bigint, 'tech_a: lee el parque P ligado');
select is((select count(*) from public.assets where site_id = :'site_p'), 2::bigint, 'tech_a: lee las turbinas de P');
select is((select count(*) from public.wind_turbine_specs where asset_id in (:'asset_p1', :'asset_p2')), 2::bigint,
  'tech_a: lee las specs de P');
select is((select count(*) from public.sites where id = :'site_q'), 0::bigint, 'tech_a: no lee el parque Q no ligado');
select is((select count(*) from public.assets where site_id = :'site_q'), 0::bigint, 'tech_a: no lee turbinas de Q');
select is((select count(*) from public.wind_turbine_specs where asset_id = :'asset_q1'), 0::bigint, 'tech_a: no lee specs de Q');
select is((select count(*) from public.sites where id = :'site_a'), 1::bigint, 'tech_a: sigue leyendo el parque de A ligado');
select is((select count(*) from public.sites where id = :'site_a_loose'), 0::bigint,
  'tech_a: un parque de A no ligado a sus proyectos ya no');
-- Parque S desligado: el parque no, pero la turbina de la inspección de su proyecto sí
select is((select count(*) from public.sites where id = :'site_s'), 0::bigint, 'tech_a: el parque desligado S no');
select is((select count(*) from public.assets where id = :'asset_s1'), 1::bigint, 'tech_a: la turbina inspeccionada de S sí');
select is((select count(*) from public.wind_turbine_specs where asset_id = :'asset_s1'), 1::bigint,
  'tech_a: las specs de la turbina inspeccionada de S sí');

select tests.login_as(:'service_a');
select is((select count(*) from public.sites where id = :'site_p'), 1::bigint, 'service_a: lee el parque P');
select tests.login_as(:'tech_b');
select is((select count(*) from public.sites where id = :'site_p'), 1::bigint, 'tech_b: lee P (ligado a project_b)');
select is((select count(*) from public.assets where id = :'asset_s1'), 0::bigint, 'tech_b: la turbina de S no');
select is((select count(*) from public.sites where id = :'site_a'), 0::bigint, 'tech_b: el parque de A no');
select tests.logout();

-- Técnico inactivo: nada
update public.profiles set is_active = false where id = :'tech_a';
select tests.login_as(:'tech_a');
select ok(not private.is_crew_of_site(:'site_p'), 'tech_a inactivo: no es personal del parque');
select is((select count(*) from public.sites where id = :'site_p'), 0::bigint, 'tech_a inactivo: no lee P');
select tests.logout();
update public.profiles set is_active = true where id = :'tech_a';

-- Admin: todo
select tests.login_as(:'admin');
select is((select count(*) from public.sites where id in (:'site_p', :'site_q', :'site_s', :'site_a_loose')), 4::bigint,
  'admin: lee todos los parques');
select tests.logout();

-- 6. RPC de la app: el piloto de A ve las turbinas del parque del catálogo ligado
select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a');
select tests.login_as(:'pilot_a');
select is((select count(*) from jsonb_array_elements(public.app_project_turbines(:'project_a') -> 'turbines') t
    where t ->> 'id' in (:'asset_p1', :'asset_p2')), 2::bigint, 'pilot_a: app_project_turbines trae las turbinas de P');
select ok(public.app_flight_projects() -> 0 -> 'site_ids' @> to_jsonb(:'site_p'::text), 'pilot_a: app_flight_projects trae P');
select tests.logout();

select * from finish();
rollback;
