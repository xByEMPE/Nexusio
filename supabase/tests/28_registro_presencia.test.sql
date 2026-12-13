begin;
\ir helpers.psql
select plan(29);

select w ->> 'org_a' as org_a, w ->> 'project_a' as project_a,
  w ->> 'admin' as admin, w ->> 'tech_a' as tech_a, w ->> 'mgr_a' as mgr_a, w ->> 'mgr_b' as mgr_b
from (select tests.make_world() as w) s \gset

-- Piloto de A, asignado a A
select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a');

-- ---- Registro de cambios: solo admin ---------------------------------------------------------------------------
select ok((select count(*) > 0 from public.change_log where project_id = :'project_a'::uuid), 'hay historial de A');
select tests.login_as(:'tech_a');
select is((select count(*) from public.change_log), 0::bigint, 'técnico asignado: 0 filas de change_log');
select tests.logout();
select count(*) as cl_total from public.change_log \gset
select tests.login_as(:'admin');
select is((select count(*) from public.change_log), :cl_total::bigint, 'admin: lee todas las filas');
select tests.logout();

-- ---- Presencia en la app ---------------------------------------------------------------------------------------
-- Antes de usar la app: nulos en las funciones de pilotos
select tests.login_as(:'mgr_a');
select is((select p -> 'app_last_seen_at' from jsonb_array_elements(public.portal_client_pilots(:'org_a')) p
  where p ->> 'user_id' = :'pilot_a'), 'null'::jsonb, 'portal: sin uso, app_last_seen_at nulo');
select is((select p -> 'app_version' from jsonb_array_elements(public.portal_client_pilots(:'org_a')) p
  where p ->> 'user_id' = :'pilot_a'), 'null'::jsonb, 'portal: sin uso, app_version nulo');

-- El piloto reporta
select tests.login_as(:'pilot_a');
select lives_ok($$select public.app_report_presence(5, '4.1', 'Pixel 7')$$, 'piloto reporta presencia');
select is((select count(*) from public.pilot_app_presence where user_id = :'pilot_a'), 1::bigint, 'su fila existe');
select is((select row(version_code, version_name, device_model)::text from public.pilot_app_presence where user_id = :'pilot_a'),
  row(5, '4.1', 'Pixel 7')::text, 'su fila con versión y equipo');
select ok((select last_seen_at = now() from public.pilot_app_presence where user_id = :'pilot_a'), 'last_seen_at = now()');
select throws_ok(format('insert into public.pilot_app_presence (user_id, last_seen_at, version_name, version_code) values (%L, now(), %L, 1)',
  :'pilot_a', 'x'), '42501', null, 'sin insert directo');
select throws_ok('update public.pilot_app_presence set version_name = ''hack''', '42501', null, 'sin update directo');

-- Otro usuario no la lee; el admin sí
select tests.login_as(:'mgr_a');
select is((select count(*) from public.pilot_app_presence), 0::bigint, 'el Gerente no lee la tabla');
select tests.login_as(:'tech_a');
select is((select count(*) from public.pilot_app_presence), 0::bigint, 'otro usuario no lee la fila');
select tests.login_as(:'admin');
select is((select count(*) from public.pilot_app_presence where user_id = :'pilot_a'), 1::bigint, 'el admin la lee');

-- El Gerente la ve por portal_client_pilots
select tests.login_as(:'mgr_a');
select is((select p ->> 'app_version' from jsonb_array_elements(public.portal_client_pilots(:'org_a')) p
  where p ->> 'user_id' = :'pilot_a'), '4.1', 'portal: app_version = 4.1');
select is((select p ->> 'app_device' from jsonb_array_elements(public.portal_client_pilots(:'org_a')) p
  where p ->> 'user_id' = :'pilot_a'), 'Pixel 7', 'portal: app_device');
select ok((select (p ->> 'app_last_seen_at')::timestamptz is not null from jsonb_array_elements(public.portal_client_pilots(:'org_a')) p
  where p ->> 'user_id' = :'pilot_a'), 'portal: app_last_seen_at');
select is(array(select jsonb_object_keys(public.portal_client_pilots(:'org_a') -> 0) order by 1),
  array['app_device','app_last_seen_at','app_version','email','flight_seconds','full_name','is_active','is_manager',
    'license_number','projects','user_id'], 'portal: claves');
select tests.login_as(:'mgr_b');
select throws_ok(format('select public.portal_client_pilots(%L)', :'org_a'), '42501', null, 'Gerente de B no lee A');

-- Segunda llamada: actualiza sin duplicar
select tests.login_as(:'pilot_a');
select lives_ok($$select public.app_report_presence(6, '4.2', null)$$, 'segunda llamada');
select is((select count(*) from public.pilot_app_presence where user_id = :'pilot_a'), 1::bigint, 'sin duplicar');
select is((select row(version_code, version_name, device_model)::text from public.pilot_app_presence where user_id = :'pilot_a'),
  row(6, '4.2', null::text)::text, 'fila actualizada');

-- Validación
select throws_ok($$select public.app_report_presence(0, '4.1', 'Pixel 7')$$, '22023', null, 'version_code = 0: error');
select throws_ok(format('select public.app_report_presence(5, %L, null)', repeat('x', 41)), '22023', null,
  'version_name de más de 40: error');
select throws_ok(format('select public.app_report_presence(5, %L, %L)', '4.1', repeat('x', 81)), '22023', null,
  'device_model de más de 80: error');

-- Sin sesión
select tests.login_anon();
select throws_ok($$select public.app_report_presence(5, '4.1', 'Pixel 7')$$, '42501', null, 'anon: sin permiso');
select tests.logout();
select throws_ok($$select public.app_report_presence(5, '4.1', 'Pixel 7')$$, '42501', null, 'auth.uid() nulo: 42501');

-- Cuenta desactivada con JWT válido: no actualiza su línea «App»
update public.profiles set is_active = false where id = :'pilot_a';
select tests.login_as(:'pilot_a');
select throws_ok($$select public.app_report_presence(7, '4.3', 'Pixel 8')$$, '42501', null, 'desactivado: 42501');
select tests.logout();
select is((select version_code from public.pilot_app_presence where user_id = :'pilot_a'), 6,
  'desactivado: la fila no cambia');

select * from finish();
rollback;
