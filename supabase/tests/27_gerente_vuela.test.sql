begin;
\ir helpers.psql
select plan(46);

select w ->> 'org_a' as org_a, w ->> 'org_b' as org_b, w ->> 'project_a' as project_a, w ->> 'project_b' as project_b,
  w ->> 'admin' as admin, w ->> 'mgr_a' as mgr_a, w ->> 'viewer_a' as viewer_a, w ->> 'mgr_b' as mgr_b
from (select tests.make_world() as w) s \gset

-- Piloto normal de A, asignado a A
select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a');
insert into public.licenses (project_id, package, machines_total, max_controllers)
  values (:'project_a', 'b_integral', 1, 2);
-- Segundo proyecto de A: el Gerente lo lee, pero no vuela en él
insert into public.projects (organization_id, name, code) values (:'org_a', 'Proyecto A2', 'PA2') returning id as project_a2 \gset
-- mgr_a también es piloto de B y vuela en B: quitarle la marca en A no toca B
select tests.add_member(:'org_b', :'mgr_a', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values (:'project_b', :'mgr_a');

-- Columna y regla
select is((select flies from public.organization_members where organization_id = :'org_a' and user_id = :'mgr_a'),
  false, 'flies: false por defecto');
select throws_ok(format('update public.organization_members set flies = true where organization_id = %L and user_id = %L',
  :'org_a', :'viewer_a'), '23514', null, 'check: un Lector no puede volar');
select throws_ok(format('update public.organization_members set flies = true where organization_id = %L and user_id = %L',
  :'org_a', :'pilot_a'), '23514', null, 'check: flies solo para Gerente (piloto)');
select tests.create_user('viewer2@w.test') as viewer2 \gset
select throws_ok(format('insert into public.organization_members (organization_id, user_id, role, flies) values (%L, %L, %L, true)',
  :'org_a', :'viewer2', 'client_viewer'), '23514', null, 'check: alta de Lector con flies');

-- Quién vuela: una sola definición
select is(private.is_client_flyer(:'org_a', :'pilot_a'), true, 'is_client_flyer: piloto');
select is(private.is_client_flyer(:'org_a', :'mgr_a'), false, 'is_client_flyer: Gerente sin flies');
select is(private.is_client_flyer(:'org_a', :'viewer_a'), false, 'is_client_flyer: Lector');
select is(private.is_client_flyer(:'org_b', :'pilot_a'), false, 'is_client_flyer: no miembro');

-- Sin flies no se asigna
select throws_ok(format('insert into public.project_assignments (project_id, user_id) values (%L, %L)', :'project_a', :'mgr_a'),
  'P0001', null, 'Gerente sin flies: no se asigna');

-- Con flies sí
update public.organization_members set flies = true where organization_id = :'org_a' and user_id = :'mgr_a';
select is(private.is_client_flyer(:'org_a', :'mgr_a'), true, 'is_client_flyer: Gerente con flies');
select lives_ok(format('insert into public.project_assignments (project_id, user_id) values (%L, %L)', :'project_a', :'mgr_a'),
  'Gerente con flies: se asigna');
-- Gerente que vuela en A no se asigna a un proyecto de un cliente donde no vuela
select throws_ok(format('insert into public.project_assignments (project_id, user_id) values (%L, %L)', :'project_b', :'mgr_b'),
  'P0001', null, 'Gerente de B sin flies: no se asigna en B');

-- Lo que ve el Gerente que vuela
select tests.login_as(:'mgr_a');
select is((select (p ->> 'is_client_pilot')::boolean from jsonb_array_elements(public.app_flight_projects()) p
  where p ->> 'id' = :'project_a'), true, 'app_flight_projects: A con is_client_pilot');
select is((select p -> 'license' from jsonb_array_elements(public.app_flight_projects()) p where p ->> 'id' = :'project_a'),
  '{"package": "b_integral", "status": "active"}'::jsonb, 'app_flight_projects: A con licencia');
select is((select count(*)::int from jsonb_array_elements(public.app_flight_projects()) p where p ->> 'id' = :'project_a2'),
  0, 'app_flight_projects: A2 (no asignado) no aparece');
select is(private.can_fly_project(:'project_a'), true, 'can_fly_project: A');
select is(private.can_fly_project(:'project_a2'), false, 'can_fly_project: A2 no');
select is(jsonb_array_length(public.app_project_turbines(:'project_a') -> 'turbines'), 1, 'app_project_turbines: A');
select is((public.app_log_flight(jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'seconds', 120,
  'started_at', '2026-12-12T10:00:00Z', 'source', 'app', 'project_id', :'project_a'))) ->> 'applied')::int, 1,
  'app_log_flight: registra horas en A');
select is((select count(*)::int from public.project_assignments where project_id = :'project_a' and user_id = :'mgr_a'), 1,
  'assignments_select: lee su asignación');
-- Sigue siendo Gerente
select is(private.is_client_reader(:'project_a'), true, 'is_client_reader: A');
select is(private.is_client_reader(:'project_a2'), true, 'is_client_reader: A2');
select is((select count(*)::int from public.projects where organization_id = :'org_a'), 2, 'lee los dos proyectos de A');
select is((select count(*)::int from public.inspections where project_id = :'project_a'), 1, 'lee las inspecciones de A');
select is((select (p ->> 'is_manager')::boolean from jsonb_array_elements(public.portal_client_pilots(:'org_a')) p
  where p ->> 'user_id' = :'mgr_a'), true, 'portal_client_pilots: Gerente con is_manager');
select is((select (p ->> 'is_manager')::boolean from jsonb_array_elements(public.portal_client_pilots(:'org_a')) p
  where p ->> 'user_id' = :'pilot_a'), false, 'portal_client_pilots: piloto sin is_manager');
select is(array(select jsonb_object_keys(public.portal_client_pilots(:'org_a') -> 0) order by 1),
  array['app_device','app_last_seen_at','app_version','email','flight_seconds','full_name','is_active','is_manager',
    'license_number','projects','user_id'],
  'portal_client_pilots: claves');
select tests.logout();

-- Panel del dueño
select tests.login_as(:'admin');
select is(jsonb_array_length(public.admin_client_pilots(:'org_a')), 2, 'client_pilots: piloto y Gerente que vuela');
select is((select (p ->> 'is_manager')::boolean from jsonb_array_elements(public.admin_client_pilots(:'org_a')) p
  where p ->> 'user_id' = :'mgr_a'), true, 'client_pilots: Gerente con is_manager');
select is((select p -> 'projects' from jsonb_array_elements(public.admin_client_pilots(:'org_a')) p where p ->> 'user_id' = :'mgr_a'),
  jsonb_build_array(jsonb_build_object('id', :'project_a'::uuid, 'name', 'Proyecto A')), 'client_pilots: proyectos del Gerente en A');
select is((public.admin_client_overview(:'org_a') -> 'totals' ->> 'pilots')::int, 2, 'overview: pilots cuenta a quienes vuelan');
select is(jsonb_array_length(public.admin_client_pilots(:'org_b')), 1, 'client_pilots B: solo mgr_a como piloto, no mgr_b');
select tests.logout();

-- El piloto normal, sin cambios
select tests.login_as(:'pilot_a');
select is((public.app_flight_projects() -> 0 ->> 'is_client_pilot')::boolean, true, 'piloto: is_client_pilot');
select is(jsonb_array_length(public.app_flight_projects()), 1, 'piloto: un proyecto');
select is(private.can_fly_project(:'project_a'), true, 'piloto: can_fly_project');
select is(private.is_client_reader(:'project_a'), false, 'piloto: no lee el portal');
select tests.logout();

-- Deja de volar: se borran sus asignaciones en A, no en B; conserva el portal
update public.organization_members set flies = false where organization_id = :'org_a' and user_id = :'mgr_a';
select is((select count(*)::int from public.project_assignments a join public.projects pj on pj.id = a.project_id
  where a.user_id = :'mgr_a' and pj.organization_id = :'org_a'), 0, 'flies=false: sin asignaciones en A');
select is((select count(*)::int from public.project_assignments where user_id = :'mgr_a' and project_id = :'project_b'), 1,
  'flies=false: conserva su asignación en B');
select is((select count(*)::int from public.project_assignments where user_id = :'pilot_a'), 1, 'flies=false: el piloto conserva la suya');
select tests.login_as(:'mgr_a');
select is((select count(*)::int from jsonb_array_elements(public.app_flight_projects()) p where p ->> 'id' = :'project_a'), 0,
  'flies=false: la app ya no le lista A');
select is(private.is_client_reader(:'project_a'), true, 'flies=false: sigue leyendo el portal');
select tests.logout();
select tests.login_as(:'admin');
select is(jsonb_array_length(public.admin_client_pilots(:'org_a')), 1, 'flies=false: client_pilots sin el Gerente');
select tests.logout();

-- Cambio de rol de un Gerente que vuela: flies se apaga solo y se borran sus asignaciones
update public.organization_members set flies = true where organization_id = :'org_a' and user_id = :'mgr_a';
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'mgr_a');
select lives_ok(format('update public.organization_members set role = %L where organization_id = %L and user_id = %L',
  'client_viewer', :'org_a', :'mgr_a'), 'cambio de rol a Lector: no viola el check');
select is((select flies from public.organization_members where organization_id = :'org_a' and user_id = :'mgr_a'), false,
  'cambio de rol: flies queda en false');
select is((select count(*)::int from public.project_assignments where user_id = :'mgr_a' and project_id = :'project_a'), 0,
  'cambio de rol: sin asignaciones en A');

-- Salida de la organización de un Gerente que vuela
update public.organization_members set role = 'client_manager', flies = true where organization_id = :'org_a' and user_id = :'mgr_a';
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'mgr_a');
delete from public.organization_members where organization_id = :'org_a' and user_id = :'mgr_a';
select is((select count(*)::int from public.project_assignments where user_id = :'mgr_a' and project_id = :'project_a'), 0,
  'salida: sin asignaciones en A');

select * from finish();
rollback;
