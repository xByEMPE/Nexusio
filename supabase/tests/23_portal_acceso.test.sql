begin;
\ir helpers.psql
select plan(73);

select w ->> 'org_a' as org_a, w ->> 'org_b' as org_b, w ->> 'project_a' as project_a, w ->> 'project_b' as project_b,
  w ->> 'inspection_a' as insp_a, w ->> 'capture_a' as cap_a, w ->> 'site_a' as site_a, w ->> 'asset_a' as asset_a,
  w ->> 'admin' as admin, w ->> 'tech_a' as tech_a, w ->> 'mgr_a' as mgr_a, w ->> 'viewer_a' as viewer_a,
  w ->> 'mgr_b' as mgr_b
from (select tests.make_world() as w) s \gset
select id as t_crack from public.finding_types where code = 'crack' \gset

-- Mundo (como postgres): segundo proyecto de A con su propio parque, un daño confirmado en inspección
-- aprobada y un comentario en cada proyecto; viewer_a2 registrado solo en A2; un piloto de A asignado a A.
insert into public.sites (organization_id, kind, name) values (:'org_a', 'wind_farm', 'Parque A2') returning id as site_a2 \gset
insert into public.assets (organization_id, site_id, kind, name) values (:'org_a', :'site_a2', 'wind_turbine', 'WTG-21') returning id as asset_a2 \gset
insert into public.wind_turbine_specs (asset_id, manufacturer, model, blade_length_m) values (:'asset_a2', 'Vestas', 'V112', 61.2);
insert into public.projects (organization_id, name, code) values (:'org_a', 'Proyecto A2', 'PA2') returning id as project_a2 \gset
insert into public.project_sites (project_id, site_id) values (:'project_a2', :'site_a2');
insert into public.inspections (project_id, asset_id, kind, blade_length_m) values (:'project_a2', :'asset_a2', 'wind_blade', 61.2) returning id as insp_a2 \gset
insert into public.captures (project_id, inspection_id, spectrum, sha256, file_name, original_path, width_px, height_px)
  values (:'project_a2', :'insp_a2', 'rgb', repeat('c', 64), 'c.jpg', 'o/c.jpg', 5280, 3956) returning id as cap_a2 \gset

insert into public.findings (project_id, inspection_id, capture_id, type_id, severity, region, status)
  values (:'project_a', :'insp_a', :'cap_a', :'t_crack', 3, '{"type":"box","points":[[0.1,0.1],[0.2,0.2]]}', 'confirmed')
  returning id as f_a \gset
insert into public.findings (project_id, inspection_id, capture_id, type_id, severity, region, status)
  values (:'project_a2', :'insp_a2', :'cap_a2', :'t_crack', 3, '{"type":"box","points":[[0.1,0.1],[0.2,0.2]]}', 'confirmed')
  returning id as f_a2 \gset
update public.inspections set status = 'approved' where id in (:'insp_a', :'insp_a2');
insert into public.comments (project_id, inspection_id, finding_id, author_id, body)
  values (:'project_a', :'insp_a', :'f_a', :'admin', 'comentario A');
insert into public.comments (project_id, inspection_id, finding_id, author_id, body)
  values (:'project_a2', :'insp_a2', :'f_a2', :'admin', 'comentario A2');

select tests.create_user('viewer_a2@w.test') as viewer_a2 \gset
select tests.add_member(:'org_a', :'viewer_a2', 'client_viewer');
insert into public.project_assignments (project_id, user_id) values (:'project_a2', :'viewer_a2');
select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a');

-- Un run de la IA sobre la foto de cada proyecto
insert into public.ai_runs (capture_id, status, model, model_version, findings_count) values (:'cap_a', 'done', 'm', 'v1', 1);
insert into public.ai_runs (capture_id, status, model, model_version, findings_count) values (:'cap_a2', 'done', 'm', 'v1', 1);

select :'org_a' || '/' || :'project_a' || '/' || :'insp_a' || '/captures/' || :'cap_a' || '/original.jpg' as path_a \gset
select :'org_a' || '/' || :'project_a2' || '/' || :'insp_a2' || '/captures/' || :'cap_a2' || '/original.jpg' as path_a2 \gset

-- 1. is_client_reader
select tests.login_as(:'mgr_a');
select ok(private.is_client_reader(:'project_a'), 'mgr_a lee project_a');
select ok(private.is_client_reader(:'project_a2'), 'mgr_a lee project_a2');
select tests.login_as(:'viewer_a');
select ok(private.is_client_reader(:'project_a'), 'viewer_a lee project_a (registrado)');
select ok(not private.is_client_reader(:'project_a2'), 'viewer_a no lee project_a2 (no registrado)');
select tests.login_as(:'viewer_a2');
select ok(not private.is_client_reader(:'project_a'), 'viewer_a2 no lee project_a');
select ok(private.is_client_reader(:'project_a2'), 'viewer_a2 lee project_a2');
select tests.login_as(:'mgr_b');
select ok(not private.is_client_reader(:'project_a'), 'mgr_b (otro cliente) no lee project_a');
select tests.login_as(:'pilot_a');
select ok(not private.is_client_reader(:'project_a'), 'pilot_a (asignado) no es lector');
select tests.logout();
update public.profiles set is_active = false where id = :'viewer_a';
select tests.login_as(:'viewer_a');
select ok(not private.is_client_reader(:'project_a'), 'viewer_a inactivo no lee');
select tests.logout();
update public.profiles set is_active = true where id = :'viewer_a';

-- 2. viewer_a solo ve lo de project_a, incluso por consulta directa
select tests.login_as(:'viewer_a');
select is((select count(*) from public.projects), 1::bigint, 'viewer_a: un proyecto');
select is((select id::text from public.projects), :'project_a', 'viewer_a: el proyecto es A');
select is((select array_agg(id::text) from public.sites), array[:'site_a'], 'viewer_a: solo site_a');
select is((select array_agg(id::text) from public.assets), array[:'asset_a'], 'viewer_a: solo activos de site_a');
select is((select array_agg(asset_id::text) from public.wind_turbine_specs), array[:'asset_a'], 'viewer_a: solo specs de esos activos');
select is((select array_agg(id::text) from public.findings), array[:'f_a'], 'viewer_a: solo daños de A');
select is((select array_agg(project_id::text) from public.comments), array[:'project_a'], 'viewer_a: solo comentarios de A');
select is((select count(*) from public.inspections where project_id = :'project_a2'), 0::bigint, 'viewer_a: inspecciones de A2 no');
select is((select count(*) from public.captures where project_id = :'project_a2'), 0::bigint, 'viewer_a: imágenes de A2 no');
select ok(private.storage_can_read(:'path_a'), 'viewer_a: storage de A sí');
select ok(not private.storage_can_read(:'path_a2'), 'viewer_a: storage de A2 no');
select is((select count(*) from public.ai_runs where capture_id = :'cap_a2'), 0::bigint, 'viewer_a: runs de la IA de A2 no');
select is((select count(*) from public.ai_runs where capture_id = :'cap_a'), 1::bigint, 'viewer_a: runs de la IA de A sí');
select throws_ok(format('select public.mark_finding_reviewed(%L)', :'f_a'), 'P0001', 'not_allowed', 'viewer_a: no marca revisado');
select tests.logout();

-- 3. Gerente: ambos proyectos, comenta y marca en A2
select tests.login_as(:'mgr_a');
select is((select count(*) from public.projects), 2::bigint, 'mgr_a: dos proyectos');
select is((select count(*) from public.sites), 2::bigint, 'mgr_a: dos parques');
select is((select count(*) from public.findings), 2::bigint, 'mgr_a: daños de ambos');
select ok(private.can_comment_project(:'project_a2'), 'mgr_a: comenta en A2');
select lives_ok(format('select public.mark_finding_reviewed(%L)', :'f_a2'), 'mgr_a: marca revisado en A2');
select tests.logout();

-- 4. Técnico asignado solo a A: desde 20261216000100 lee por proyecto (parques ligados a A), no todo el cliente
select tests.login_as(:'tech_a');
select is((select array_agg(id::text) from public.sites where id in (:'site_a', :'site_a2')), array[:'site_a'], 'tech_a: site_a, no site_a2');
select is((select array_agg(id::text) from public.assets where id in (:'asset_a', :'asset_a2')), array[:'asset_a'], 'tech_a: activos de A, no de A2');
select is((select array_agg(asset_id::text) from public.wind_turbine_specs where asset_id in (:'asset_a', :'asset_a2')), array[:'asset_a'], 'tech_a: specs de A, no de A2');
select tests.logout();

-- 5. Regresión: el piloto asignado sigue con la app (por RPC) y sin lectura directa de tablas (como desde 20261213000100)
select tests.login_as(:'pilot_a');
select is((public.app_flight_projects() -> 0 ->> 'id'), :'project_a', 'pilot_a: app_flight_projects trae A');
select is(jsonb_array_length(public.app_project_turbines(:'project_a') -> 'turbines'), 1, 'pilot_a: turbinas de A por RPC');
select is((select count(*) from public.sites) + (select count(*) from public.assets) + (select count(*) from public.projects),
  0::bigint, 'pilot_a: sigue sin leer sites/assets/projects directo');
select tests.logout();

-- 6. assignments_select: el Lector lee exactamente su propia fila
select tests.login_as(:'viewer_a2');
select is((select array_agg(project_id::text) from public.project_assignments), array[:'project_a2'], 'viewer_a2: solo su asignación');
select tests.logout();

-- 6b. Turbina inspeccionada cuyo parque ya no está ligado al proyecto: el Lector registrado la sigue leyendo
delete from public.project_sites where project_id = :'project_a' and site_id = :'site_a';
select tests.login_as(:'viewer_a');
select is((select count(*) from public.sites where id = :'site_a'), 0::bigint, 'parque desligado: viewer_a ya no lee site_a');
select is((select array_agg(id::text) from public.assets), array[:'asset_a'], 'parque desligado: viewer_a lee la turbina inspeccionada');
select is((select array_agg(asset_id::text) from public.wind_turbine_specs), array[:'asset_a'], 'parque desligado: viewer_a lee sus specs');
select tests.login_as(:'viewer_a2');
select is((select count(*) from public.assets where id = :'asset_a'), 0::bigint, 'parque desligado: viewer_a2 (no registrado en A) no lee la turbina');
select is((select count(*) from public.wind_turbine_specs where asset_id = :'asset_a'), 0::bigint, 'parque desligado: viewer_a2 no lee sus specs');
select tests.logout();
insert into public.project_sites (project_id, site_id) values (:'project_a', :'site_a');

-- 7. «Solo apps»
update public.organizations set service_mode = 'app_only' where id = :'org_a';
select tests.login_as(:'mgr_a');
select is((select count(*) from public.projects), 0::bigint, 'solo apps: mgr_a 0 proyectos');
select is((select count(*) from public.sites), 0::bigint, 'solo apps: mgr_a 0 parques');
select is((select count(*) from public.assets), 0::bigint, 'solo apps: mgr_a 0 turbinas');
select is((select count(*) from public.findings), 0::bigint, 'solo apps: mgr_a 0 daños');
select is((select count(*) from public.comments), 0::bigint, 'solo apps: mgr_a 0 comentarios');
select is((select count(*) from public.wind_turbine_specs), 0::bigint, 'solo apps: mgr_a 0 specs');
select is((select count(*) from public.ai_runs), 0::bigint, 'solo apps: mgr_a 0 runs de la IA');
select is((select count(*) from public.captures), 0::bigint, 'solo apps: mgr_a 0 imágenes');
select ok(not private.storage_can_read(:'path_a'), 'solo apps: mgr_a sin storage de A');
select ok(not private.can_comment_project(:'project_a'), 'solo apps: mgr_a no comenta');
select throws_ok(format('select public.mark_finding_reviewed(%L)', :'f_a'), 'P0001', 'not_allowed', 'solo apps: mgr_a no marca revisado');
select is((select count(*) from public.organizations where id = :'org_a'), 1::bigint, 'solo apps: mgr_a sigue leyendo el nombre del cliente');
select tests.login_as(:'viewer_a');
select is((select count(*) from public.projects), 0::bigint, 'solo apps: viewer_a 0 proyectos');
select is((select count(*) from public.sites), 0::bigint, 'solo apps: viewer_a 0 parques');
select is((select count(*) from public.findings), 0::bigint, 'solo apps: viewer_a 0 daños');
select is((select count(*) from public.comments), 0::bigint, 'solo apps: viewer_a 0 comentarios');
select is((select count(*) from public.assets), 0::bigint, 'solo apps: viewer_a 0 turbinas');
select is((select count(*) from public.inspections), 0::bigint, 'solo apps: viewer_a 0 inspecciones');
select is((select count(*) from public.ai_runs), 0::bigint, 'solo apps: viewer_a 0 runs de la IA');
select is((select count(*) from public.captures), 0::bigint, 'solo apps: viewer_a 0 imágenes');
select ok(not private.storage_can_read(:'path_a'), 'solo apps: viewer_a sin storage de A');
select tests.login_as(:'pilot_a');
select is((public.app_flight_projects() -> 0 ->> 'id'), :'project_a', 'solo apps: pilot_a sigue viendo A en la app');
select tests.logout();
select is((select count(*) from public.project_assignments where user_id = :'viewer_a'), 1::bigint, 'solo apps: el registro del Lector se conserva');
-- Guardia: con el cliente «solo apps» no se registra un Lector
select tests.login_as(:'admin');
select throws_ok(format('insert into public.project_assignments (project_id, user_id) values (%L, %L)', :'project_a', :'viewer_a2'),
  'P0001', 'el cliente es solo apps: no admite lectores', 'solo apps: no se registra un Lector');
select tests.logout();
update public.organizations set service_mode = 'full_platform' where id = :'org_a';
select tests.login_as(:'viewer_a');
select is((select id::text from public.projects), :'project_a', 'de vuelta a full_platform: viewer_a lee A otra vez');
select tests.logout();

-- 8. Guardia de asignaciones
select tests.login_as(:'admin');
select throws_ok(format('insert into public.project_assignments (project_id, user_id) values (%L, %L)', :'project_b', :'viewer_a'),
  'P0001', 'solo se asigna personal técnico o de servicio, o un piloto o lector del cliente del proyecto',
  'viewer_a no se registra en un proyecto de otro cliente');
select throws_ok(format('insert into public.project_assignments (project_id, user_id) values (%L, %L)', :'project_a', :'mgr_a'),
  'P0001', 'solo se asigna personal técnico o de servicio, o un piloto o lector del cliente del proyecto',
  'un Gerente no se registra');
select lives_ok(format('insert into public.project_assignments (project_id, user_id) values (%L, %L)', :'project_a', :'viewer_a2'),
  'full_platform: viewer_a2 se registra en A');
select tests.logout();

-- 9. Limpieza: Lector → Gerente → Lector queda sin registros; reinvitado como piloto no vuela proyectos viejos
update public.organization_members set role = 'client_manager' where organization_id = :'org_a' and user_id = :'viewer_a';
select is((select count(*) from public.project_assignments a join public.projects pj on pj.id = a.project_id
  where a.user_id = :'viewer_a' and pj.organization_id = :'org_a'), 0::bigint, 'Lector → Gerente: 0 registros');
update public.organization_members set role = 'client_viewer' where organization_id = :'org_a' and user_id = :'viewer_a';
select is((select count(*) from public.project_assignments where user_id = :'viewer_a'), 0::bigint, 'Gerente → Lector: sigue en 0');
delete from public.organization_members where organization_id = :'org_a' and user_id = :'viewer_a2';
select is((select count(*) from public.project_assignments where user_id = :'viewer_a2'), 0::bigint, 'Lector quitado: 0 registros');
select tests.add_member(:'org_a', :'viewer_a2', 'client_pilot');
select tests.login_as(:'viewer_a2');
select ok(not private.can_fly_project(:'project_a2'), 'reinvitado como piloto: no vuela A2');
select ok(not private.can_fly_project(:'project_a'), 'reinvitado como piloto: no vuela A');
select tests.logout();

select * from finish();
rollback;
