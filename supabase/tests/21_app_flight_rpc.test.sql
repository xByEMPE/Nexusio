begin;
\ir helpers.psql
select plan(58);

select w ->> 'org_a' as org_a, w ->> 'project_a' as project_a, w ->> 'project_b' as project_b,
  w ->> 'asset_a' as asset_a, w ->> 'site_a' as site_a, w ->> 'org_b' as org_b,
  w ->> 'admin' as admin, w ->> 'tech_a' as tech_a, w ->> 'mgr_a' as mgr_a
from (select tests.make_world() as w) s \gset

select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.create_user('pilot_b@w.test') as pilot_b \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
select tests.add_member(:'org_b', :'pilot_b', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a'), (:'project_b', :'pilot_b');
update public.profiles set full_name = 'Pilota A' where id = :'pilot_a';

insert into public.licenses (project_id, package, machines_total, max_controllers)
  values (:'project_a', 'b_integral', 4, 2);

-- Piloto: solo RPC
select tests.login_as(:'pilot_a');
select is(jsonb_array_length(public.app_flight_projects()), 1, 'pilot_a: un proyecto en app_flight_projects');
select is((public.app_flight_projects() -> 0 ->> 'id'), :'project_a', 'pilot_a: el proyecto es A');
select is((public.app_flight_projects() -> 0 ->> 'client'), 'Org A', 'pilot_a: client es el nombre de la organización');
select is((public.app_flight_projects() -> 0 ->> 'wind_farm'), 'Parque A', 'pilot_a: wind_farm une los sitios');
select is((public.app_flight_projects() -> 0 -> 'site_ids' ->> 0), :'site_a', 'pilot_a: site_ids trae el sitio');
select is((public.app_flight_projects() -> 0 ->> 'is_client_pilot'), 'true', 'pilot_a: is_client_pilot');
select is((public.app_flight_projects() -> 0 -> 'license' ->> 'package'), 'b_integral', 'pilot_a: trae la licencia');
select is((public.app_flight_projects() -> 0 -> 'license' ->> 'status'), 'active', 'pilot_a: estado de la licencia');
select is(jsonb_array_length(public.app_project_turbines(:'project_a') -> 'turbines'), 1, 'pilot_a: una turbina en A');
select is((public.app_project_turbines(:'project_a') -> 'turbines' -> 0 ->> 'name'), 'WTG-01', 'pilot_a: turbina WTG-01');
select is((public.app_project_turbines(:'project_a') -> 'turbines' -> 0 -> 'wind_turbine_specs' ->> 'blade_length_m')::numeric, 61.2, 'pilot_a: largo de pala');
select is((public.app_project_turbines(:'project_a') -> 'inspections' -> 0 ->> 'asset_id'), :'asset_a', 'pilot_a: inspección del activo A');
select throws_ok(format('select public.app_project_turbines(%L)', :'project_b'), '42501', 'not_allowed', 'pilot_a: turbinas de B no');
select throws_ok(format('select public.app_project_wtgm(%L)', :'project_b'), '42501', 'not_allowed', 'pilot_a: wtgm de B no');
select is((select count(*) from public.projects) + (select count(*) from public.sites) + (select count(*) from public.assets)
  + (select count(*) from public.wind_turbine_specs) + (select count(*) from public.inspections)
  + (select count(*) from public.captures) + (select count(*) from public.organizations), 0::bigint,
  'pilot_a: ninguna tabla se lee directo (7 tablas en 0)');
select tests.logout();

-- Control positivo: las filas existen para el admin
select tests.login_as(:'admin');
select ok((select count(*) from public.projects) > 0 and (select count(*) from public.sites) > 0 and (select count(*) from public.assets) > 0
  and (select count(*) from public.wind_turbine_specs) > 0 and (select count(*) from public.inspections) > 0
  and (select count(*) from public.captures) > 0 and (select count(*) from public.organizations) > 0, 'admin sí lee las 7 tablas');
select tests.logout();

-- Personal y cliente
select tests.login_as(:'tech_a');
select is((public.app_flight_projects() -> 0 ->> 'id'), :'project_a', 'tech_a: ve A en app_flight_projects');
select is((public.app_flight_projects() -> 0 ->> 'is_client_pilot'), 'false', 'tech_a: no es piloto del cliente');
select is((public.app_flight_projects() -> 0 -> 'license' ->> 'package'), 'b_integral', 'tech_a: trae la licencia');
select is((select count(*) from public.projects), 1::bigint, 'tech_a sigue leyendo projects');
select tests.logout();
select tests.login_as(:'mgr_a');
select is(jsonb_array_length(public.app_flight_projects()), 0, 'mgr_a: no vuela, lista vacía');
select is((select count(*) from public.projects), 1::bigint, 'mgr_a sigue leyendo projects');
select tests.logout();

-- Proyecto sin licencia: license null
select tests.login_as(:'pilot_b');
select is((public.app_flight_projects() -> 0 -> 'license'), 'null'::jsonb, 'pilot_b: proyecto sin licencia trae license null');
select tests.logout();

-- wtgm
select tests.login_as(:'pilot_a');
select is(jsonb_array_length(public.app_project_wtgm(:'project_a')), 0, 'wtgm vacío sin datos');
select tests.logout();
update public.wind_turbine_specs set wtgm = '{"a":1}', hub_height_m = 90, rotor_diameter_m = 112 where asset_id = :'asset_a';
select tests.login_as(:'pilot_a');
select is(jsonb_array_length(public.app_project_wtgm(:'project_a')), 1, 'wtgm con 1 turbina');
select is((public.app_project_wtgm(:'project_a') -> 0 ->> 'id'), :'asset_a', 'wtgm: id = asset');
select is((public.app_project_wtgm(:'project_a') -> 0 ->> 'wind_farm'), 'Parque A', 'wtgm: wind_farm = sitio');
select is((public.app_project_wtgm(:'project_a') -> 0 ->> 'tower_height_m')::numeric, 90::numeric, 'wtgm: tower_height_m = hub_height_m');
select is(public.app_turbine_wtgm(:'asset_a'), '{"a":1}'::jsonb, 'app_turbine_wtgm de A');
select tests.logout();
select tests.login_as(:'pilot_b');
select throws_ok(format('select public.app_turbine_wtgm(%L)', :'asset_a'), '42501', 'not_allowed', 'pilot_b: turbina de A no');
select tests.logout();
select tests.login_anon();
select throws_ok('select public.app_flight_projects()', '42501', null, 'anon no llama app_flight_projects');
select tests.logout();

-- lease_size
select is((select lease_size from public.licenses where project_id = :'project_a'), 10, 'lease_size por defecto 10');

-- Perfil
select tests.login_as(:'pilot_a');
select is((public.app_my_pilot_profile() ->> 'license_number'), null, 'perfil: sin número de licencia');
select is((public.app_my_pilot_profile() ->> 'flight_seconds')::int, 0, 'perfil: 0 segundos');
select is((public.app_my_pilot_profile() ->> 'full_name'), 'Pilota A', 'perfil: nombre');
select tests.logout();
select tests.login_as(:'admin');
insert into public.pilot_profiles (user_id, license_number) values (:'pilot_a', 'AFAC-123');
select tests.logout();
select tests.login_as(:'pilot_a');
select is((public.app_my_pilot_profile() ->> 'license_number'), 'AFAC-123', 'perfil: número capturado por el admin');
select is(tests.affected('update public.pilot_profiles set license_number = ''X'''), 0::bigint, 'pilot_a no edita su perfil');
select tests.logout();

-- Tiempo de vuelo
select gen_random_uuid() as f1, gen_random_uuid() as f2, gen_random_uuid() as f3 \gset
select format('[{"id":"%s","seconds":600,"started_at":"2026-12-01T10:00:00Z","source":"app","project_id":"%s","asset_id":"%s","aircraft_serial":"SN1"},
  {"id":"%s","seconds":300,"started_at":"2026-12-01T11:00:00Z","source":"manual"}]', :'f1', :'project_a', :'asset_a', :'f2') as two \gset
select tests.login_as(:'pilot_a');
select is((public.app_log_flight(:'two'::jsonb) ->> 'applied')::int, 2, 'log: se aplican 2');
select is((public.app_my_pilot_profile() ->> 'flight_seconds')::int, 900, 'log: 900 s acumulados');
select is(public.app_log_flight(:'two'::jsonb), '{"applied":0,"duplicates":2,"flight_seconds":900}'::jsonb, 'log: repetir da 0 aplicados, 2 duplicados');
select throws_ok(format('select public.app_log_flight(%L)', format('[{"id":"%s","seconds":5,"started_at":"2026-12-01T10:00:00Z","source":"app","project_id":"%s"}]', :'f3', :'project_b')),
  '22023', 'flight_log_invalid', 'log: proyecto sin acceso');
select throws_ok(format('select public.app_log_flight(%L)', format('[{"id":"%s","seconds":0,"started_at":"2026-12-01T10:00:00Z","source":"app"}]', :'f3')),
  '22023', 'flight_log_invalid', 'log: seconds = 0');
select throws_ok(format('select public.app_log_flight(%L)', format('[{"id":"%s","seconds":86401,"started_at":"2026-12-01T10:00:00Z","source":"app"}]', :'f3')),
  '22023', 'flight_log_invalid', 'log: seconds > 86400');
select throws_ok(format('select public.app_log_flight(%L)', format('[{"id":"%s","seconds":5,"started_at":"2026-12-01T10:00:00Z","source":"otro"}]', :'f3')),
  '22023', 'flight_log_invalid', 'log: source inválido');
select throws_ok(format('select public.app_log_flight(%L)', format('[{"id":"%s","seconds":"5","started_at":"2026-12-01T10:00:00Z","source":"app"}]', :'f3')),
  '22023', 'flight_log_invalid', 'log: seconds de tipo texto');
select throws_ok(format('select public.app_log_flight(%L)', format('[{"id":"%s","seconds":5,"source":"app"}]', :'f3')),
  '22023', 'flight_log_invalid', 'log: falta started_at');
select throws_ok('select public.app_log_flight(''{"a":1}'')', '22023', 'flight_log_invalid', 'log: no es arreglo');
select throws_ok(format('select public.app_log_flight(%L)', (select jsonb_agg(jsonb_build_object('id', gen_random_uuid(), 'seconds', 1,
  'started_at', '2026-12-01T10:00:00Z', 'source', 'app')) from generate_series(1, 201))), '22023', 'flight_log_invalid', 'log: más de 200 entradas');
-- Atómica: una entrada válida y otra inválida no insertan nada
select throws_ok(format('select public.app_log_flight(%L)', format('[{"id":"%s","seconds":5,"started_at":"2026-12-01T10:00:00Z","source":"app"},{"id":"x","seconds":5,"started_at":"2026-12-01T10:00:00Z","source":"app"}]', :'f3')),
  '22023', 'flight_log_invalid', 'log: entrada inválida aborta la llamada');
select is((select count(*) from public.pilot_flight_logs where id = :'f3'), 0::bigint, 'log: atómica, no se insertó la válida');
select throws_ok(format('insert into public.pilot_flight_logs (id, user_id, seconds, started_at, source) values (gen_random_uuid(), %L, 5, now(), ''app'')', :'pilot_a'),
  '42501', null, 'pilot_a no escribe directo en pilot_flight_logs');
select is((select count(*) from public.pilot_flight_logs), 2::bigint, 'pilot_a lee sus 2 registros');
select tests.logout();
select tests.login_as(:'tech_a');
select is((select count(*) from public.pilot_flight_logs where user_id = :'pilot_a'), 0::bigint, 'tech_a no lee los registros de pilot_a');
select tests.logout();
select tests.login_as(:'admin');
select is((select count(*) from public.pilot_flight_logs where user_id = :'pilot_a'), 2::bigint, 'admin lee los registros de pilot_a');
select tests.logout();
select tests.login_anon();
select throws_ok('select public.app_log_flight(''[]'')', '42501', null, 'anon no registra vuelos');
select tests.logout();

-- Inspección en borrado: oculta para piloto y técnico, visible para el admin
update public.inspections set deleting_at = now() where project_id = :'project_a';
select tests.login_as(:'pilot_a');
select is(jsonb_array_length(public.app_project_turbines(:'project_a') -> 'inspections'), 0, 'pilot_a no ve inspecciones en borrado');
select tests.logout();
select tests.login_as(:'tech_a');
select is(jsonb_array_length(public.app_project_turbines(:'project_a') -> 'inspections'), 0, 'tech_a no ve inspecciones en borrado');
select tests.logout();
select tests.login_as(:'admin');
select is(jsonb_array_length(public.app_project_turbines(:'project_a') -> 'inspections'), 1, 'admin sí ve inspecciones en borrado');
select tests.logout();

select * from finish();
rollback;
