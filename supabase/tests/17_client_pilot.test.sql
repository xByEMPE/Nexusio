begin;
\ir helpers.psql
select plan(38);

select w ->> 'org_a' as org_a, w ->> 'org_b' as org_b, w ->> 'project_a' as project_a, w ->> 'project_b' as project_b,
  w ->> 'inspection_a' as insp_a, w ->> 'asset_a' as asset_a, w ->> 'site_a' as site_a, w ->> 'capture_a' as cap_a,
  w ->> 'admin' as admin, w ->> 'tech_a' as tech_a, w ->> 'mgr_a' as mgr_a, w ->> 'viewer_a' as viewer_a
from (select tests.make_world() as w) s \gset

-- Mundo ampliado: tres pilotos de cliente
select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.create_user('pilot_idle@w.test') as pilot_idle \gset
select tests.create_user('pilot_b@w.test') as pilot_b \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
select tests.add_member(:'org_a', :'pilot_idle', 'client_pilot');
select tests.add_member(:'org_b', :'pilot_b', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a');

-- Un daño confirmado en una inspección aprobada: lo ve el cliente, no el piloto
select id as t_crack from public.finding_types where code = 'crack' \gset
-- Piloto en dos organizaciones, asignado en ambas; piloto inactivo asignado a A
select tests.create_user('pilot_multi@w.test') as pilot_multi \gset
select tests.create_user('pilot_off@w.test') as pilot_off \gset
select tests.add_member(:'org_a', :'pilot_multi', 'client_pilot');
select tests.add_member(:'org_b', :'pilot_multi', 'client_pilot');
select tests.add_member(:'org_a', :'pilot_off', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values
  (:'project_a', :'pilot_multi'), (:'project_b', :'pilot_multi'), (:'project_a', :'pilot_off');
update public.profiles set is_active = false where id = :'pilot_off';
-- Un run de la IA sobre la foto de A (conteo de daños): lo ve el personal y el cliente, no el piloto
insert into public.ai_runs (capture_id, status, model, model_version, findings_count)
  values (:'cap_a', 'done', 'm', 'v1', 7);
select tests.login_as(:'admin');
update public.inspections set status = 'approved' where id = :'insp_a';
insert into public.findings (project_id, inspection_id, capture_id, type_id, severity, region, status)
  values (:'project_a', :'insp_a', :'cap_a', :'t_crack', 3, '{"type":"box","points":[[0.1,0.1],[0.2,0.2]]}', 'confirmed');
insert into public.comments (project_id, inspection_id, author_id, author_name, body)
  values (:'project_a', :'insp_a', :'admin', 'Admin', 'nota interna');
select tests.logout();

-- Piloto asignado: solo lectura de su proyecto
select tests.login_as(:'pilot_a');
select is((select count(*) from public.projects), 0::bigint, 'pilot_a ve proyectos por tabla no; usa las RPC de la app');
select is((select count(*) from public.sites), 0::bigint, 'pilot_a ve sitios por tabla no; usa las RPC de la app');
select is((select count(*) from public.assets), 0::bigint, 'pilot_a ve activos por tabla no; usa las RPC de la app');
select is((select count(*) from public.wind_turbine_specs), 0::bigint, 'pilot_a ve specs por tabla no; usa las RPC de la app');
select is((select count(*) from public.inspections), 0::bigint, 'pilot_a ve inspecciones por tabla no; usa las RPC de la app');
select is((select count(*) from public.organizations), 0::bigint, 'pilot_a ve organizaciones por tabla no; usa las RPC de la app');
select is((select count(*) from public.project_assignments where user_id = :'pilot_a'), 1::bigint, 'pilot_a ve su propia asignación');
select is(tests.affected(format('update public.inspections set status = ''captured'' where id = %L', :'insp_a')), 0::bigint, 'pilot_a no edita inspecciones');
select is((select count(*) from public.findings), 0::bigint, 'pilot_a no ve daños');
select is((select count(*) from public.comments), 0::bigint, 'pilot_a no lee comentarios');
select is((select count(*) from public.captures), 0::bigint, 'pilot_a ve fotos por tabla no; usa las RPC de la app');
select is((select count(*) from public.ai_runs), 0::bigint, 'pilot_a no ve los runs de la IA (conteo de daños)');
select throws_ok(format('insert into public.comments (project_id, inspection_id, author_id, author_name, body) values (%L, %L, %L, ''P'', ''hola'')', :'project_a', :'insp_a', :'pilot_a'), '42501', null, 'pilot_a no comenta');
select tests.logout();

-- Piloto sin asignar: nada
select tests.login_as(:'pilot_idle');
select is_empty('select 1 from public.projects', 'pilot_idle no ve proyectos');
select is_empty('select 1 from public.sites', 'pilot_idle no ve sitios');
select is_empty('select 1 from public.assets', 'pilot_idle no ve activos');
select is_empty('select 1 from public.organizations', 'pilot_idle no ve organizaciones');
select tests.logout();

-- El cliente sí ve el daño confirmado (la aserción de 0 del piloto es significativa)
select tests.login_as(:'mgr_a');
select is((select count(*) from public.findings), 1::bigint, 'mgr_a ve el daño confirmado');
select is((select count(*) from public.comments), 1::bigint, 'mgr_a lee el comentario');
select is((select count(*) from public.ai_runs where capture_id = :'cap_a'), 1::bigint, 'mgr_a sigue viendo el run de la IA');
select tests.logout();
select tests.login_as(:'viewer_a');
select is((select count(*) from public.findings), 1::bigint, 'viewer_a ve el daño confirmado');
select tests.logout();
select tests.login_as(:'pilot_off');
select is_empty('select 1 from public.projects', 'un piloto inactivo no ve proyectos');
select tests.logout();
select tests.login_as(:'pilot_multi');
select is(jsonb_array_length(public.app_flight_projects()), 2, 'pilot_multi ve sus dos proyectos asignados por la RPC');
select tests.logout();

-- Reglas de asignación
select tests.login_as(:'admin');
select throws_ok(format('insert into public.project_assignments (project_id, user_id) values (%L, %L)', :'project_a', :'pilot_b'), 'P0001', null, 'no se asigna un piloto de otra organización');
select throws_ok(format('insert into public.project_assignments (project_id, user_id) values (%L, %L)', :'project_a', :'mgr_a'), 'P0001', null, 'no se asigna a un gerente de cliente');
select lives_ok(format('insert into public.project_assignments (project_id, user_id) values (%L, %L)', :'project_a', :'pilot_idle'), 'se asigna un piloto de la organización');
select throws_ok(format('update public.project_assignments set project_id = %L where project_id = %L and user_id = %L', :'project_b', :'project_a', :'pilot_a'), 'P0001', null, 'no se mueve la asignación de un piloto a un proyecto de otra organización');

-- Al dejar de ser piloto o salir de la organización se borran sus asignaciones
update public.organization_members set role = 'client_viewer' where user_id = :'pilot_a';
select is((select count(*) from public.project_assignments where user_id = :'pilot_a'), 0::bigint, 'al cambiar de rol se borran las asignaciones');
update public.organization_members set role = 'client_pilot' where user_id = :'pilot_a';
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a');
delete from public.organization_members where user_id = :'pilot_a';
select is((select count(*) from public.project_assignments where user_id = :'pilot_a'), 0::bigint, 'al salir de la organización se borran las asignaciones');
-- Salir de la organización A no toca la asignación del piloto en la organización B
delete from public.organization_members where user_id = :'pilot_multi' and organization_id = :'org_a';
select results_eq(format('select project_id from public.project_assignments where user_id = %L', :'pilot_multi'), format('values (%L::uuid)', :'project_b'), 'la asignación en otra organización sobrevive');
select tests.logout();

-- Regresión
select tests.login_as(:'mgr_a');
select is((select count(*) from public.projects where id = :'project_a'), 1::bigint, 'mgr_a sigue viendo el proyecto A');
select is((select count(*) from public.sites where id = :'site_a'), 1::bigint, 'mgr_a sigue viendo el sitio A');
select is((select count(*) from public.assets where id = :'asset_a'), 1::bigint, 'mgr_a sigue viendo el activo A');
select tests.logout();
select tests.login_as(:'viewer_a');
select is((select count(*) from public.projects where id = :'project_a'), 1::bigint, 'viewer_a sigue viendo el proyecto A');
select is((select count(*) from public.sites where id = :'site_a'), 1::bigint, 'viewer_a sigue viendo el sitio A');
select is((select count(*) from public.assets where id = :'asset_a'), 1::bigint, 'viewer_a sigue viendo el activo A');
select tests.logout();
select tests.login_as(:'tech_a');
select results_eq('select id from public.projects', format('values (%L::uuid)', :'project_a'), 'tech_a sigue viendo solo el proyecto A');
select is((select count(*) from public.ai_runs where capture_id = :'cap_a'), 1::bigint, 'tech_a sigue viendo el run de la IA');
select tests.logout();

select * from finish();
rollback;
