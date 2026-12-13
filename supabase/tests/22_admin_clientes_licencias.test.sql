begin;
\ir helpers.psql
select plan(77);

select w ->> 'org_a' as org_a, w ->> 'org_b' as org_b, w ->> 'project_a' as project_a, w ->> 'project_b' as project_b,
  w ->> 'asset_a' as asset_a, w ->> 'site_a' as site_a, w ->> 'site_b' as site_b,
  w ->> 'admin' as admin, w ->> 'tech_a' as tech_a, w ->> 'mgr_a' as mgr_a
from (select tests.make_world() as w) s \gset

-- Preparación como postgres: no se puede crear la licencia sin usos desde la app, se insertan filas directo
select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
select tests.add_member(:'org_b', :'pilot_a', 'client_pilot');
-- Asignado también a B: admin_client_pilots(org_a) solo debe listar los proyectos de A
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a'), (:'project_b', :'pilot_a');
insert into public.pilot_profiles (user_id, license_number) values (:'pilot_a', 'AFAC-1');

insert into public.assets (organization_id, site_id, kind, name) values (:'org_a', :'site_a', 'wind_turbine', 'WTG-02') returning id as asset_2 \gset
insert into public.assets (organization_id, site_id, kind, name) values (:'org_a', :'site_a', 'wind_turbine', 'WTG-03') returning id as asset_3 \gset
insert into public.assets (organization_id, site_id, kind, name) values (:'org_a', :'site_a', 'wind_turbine', 'WTG-04') returning id as asset_4 \gset
-- Seis turbinas más, para que quepa la licencia de 10 (tope de máquinas)
insert into public.assets (organization_id, site_id, kind, name)
  select :'org_a', :'site_a', 'wind_turbine', 'WTG-' || lpad(g::text, 2, '0') from generate_series(5, 10) g;

insert into public.licenses (project_id, package, machines_total, max_controllers)
  values (:'project_a', 'b_integral', 10, 2) returning id as lic_a \gset
insert into public.license_controllers (license_id, rc_serial, label, install_id)
  values (:'lic_a', 'RC-A', 'Control A', gen_random_uuid()) returning id as ctrl_a \gset
insert into public.license_controllers (license_id, rc_serial, label, install_id)
  values (:'lic_a', 'RC-B', 'Control B', gen_random_uuid()) returning id as ctrl_b \gset
insert into public.license_leases (license_id, rc_serial, install_id, permits, status)
  values (:'lic_a', 'RC-A', gen_random_uuid(), 3, 'open') returning id as lease_a \gset
insert into public.license_leases (license_id, rc_serial, install_id, permits, status)
  values (:'lic_a', 'RC-B', gen_random_uuid(), 2, 'open') returning id as lease_b \gset

insert into public.license_usages (license_id, project_id, asset_id, state, aircraft_serial, confirmed_at) values
  (:'lic_a', :'project_a', :'asset_a', 'confirmed', 'AC-1', now()),
  (:'lic_a', :'project_a', :'asset_2', 'confirmed', null, now());
insert into public.license_usages (license_id, project_id, asset_id, state, completed_at)
  values (:'lic_a', :'project_a', :'asset_3', 'completed', now());
insert into public.license_usages (license_id, project_id, asset_id, state, lease_id, rc_serial, reserved_at)
  values (:'lic_a', :'project_a', :'asset_4', 'reserved', :'lease_a', 'RC-A', now());

insert into public.pilot_flight_logs (id, user_id, seconds, started_at, source, project_id, aircraft_serial) values
  (gen_random_uuid(), :'pilot_a', 3600, '2026-12-01T10:00:00Z', 'app', :'project_a', 'AC-2'),
  (gen_random_uuid(), :'pilot_a', 600, '2026-12-01T12:00:00Z', 'app', :'project_b', 'AC-9'),
  (gen_random_uuid(), :'pilot_a', 300, '2026-12-01T14:00:00Z', 'manual', null, 'AC-0');

-- Admin
select tests.login_as(:'admin');
-- antes de revocar B: in_open_leases = 2 (A: 3-1) + 2 (B) = 4; available = 10 - 4 usos - 4 = 2
select is((public.admin_license_overview(:'project_a') ->> 'in_open_leases')::int, 4, 'open-lease permits');
select is((public.admin_license_overview(:'project_a') ->> 'available')::int, 2, 'available before revoking');
select is((public.admin_license_overview(:'project_a') ->> 'contracted')::int, 10, 'contracted = machines_total');
select is((public.admin_license_overview(:'project_a') -> 'license' ->> 'id'), :'lic_a', 'license id');
select is((public.admin_license_overview(:'project_a') -> 'license' ->> 'max_controllers')::int, 2, 'license max_controllers');
select is((public.admin_license_overview(:'project_a') ->> 'overage')::int, 0, 'no overage');
select is((public.admin_client_equipment(:'org_a') -> 'controllers' -> 0 ->> 'rc_serial'), 'RC-A', 'controllers ordered: RC-A first');
select is((public.admin_client_equipment(:'org_a') -> 'controllers' -> 0 ->> 'open_permits')::int, 2, 'RC-A: 2 unused permits');
select is((public.admin_client_equipment(:'org_a') -> 'controllers' -> 1 ->> 'open_permits')::int, 2, 'RC-B: 2 unused permits');
select is((public.admin_client_equipment(:'org_a') -> 'controllers' -> 0 ->> 'project_name'), 'Proyecto A', 'controller project name');
select is((public.admin_client_overview(:'org_a') -> 'totals' ->> 'active_controllers')::int, 2, 'two active controllers');

select lives_ok(format('select public.admin_revoke_controller(%L)', :'ctrl_b'), 'revoke B');
select is((select status::text from public.license_leases where id = :'lease_b'), 'forfeited', 'B lease is now forfeited');
select isnt((select revoked_at from public.license_controllers where id = :'ctrl_b'), null, 'B is revoked');
-- Fecha de revocación conocida (now() es fijo en la transacción): el segundo revoke no debe moverla
select tests.logout();
update public.license_controllers set revoked_at = '2026-01-01T00:00:00Z' where id = :'ctrl_b';
select tests.login_as(:'admin');
select lives_ok(format('select public.admin_revoke_controller(%L)', :'ctrl_b'), 'revoking again does nothing');
select is((select revoked_at from public.license_controllers where id = :'ctrl_b'), '2026-01-01T00:00:00Z'::timestamptz,
  'second revoke keeps revoked_at');
select throws_ok(format('select public.admin_revoke_controller(%L)', gen_random_uuid()), 'P0002', 'controller_not_found', 'revoke: missing controller');
select throws_ok(format('select public.admin_restore_controller(%L)', gen_random_uuid()), 'P0002', 'controller_not_found', 'restore: missing controller');
select is((public.admin_license_overview(:'project_a') ->> 'forfeited_pending')::int, 2, 'forfeited pending');
select is((public.admin_license_overview(:'project_a') ->> 'in_open_leases')::int, 2, 'only lease A stays open');
select is((public.admin_license_overview(:'project_a') ->> 'confirmed')::int, 2, 'confirmed');
select is((public.admin_license_overview(:'project_a') ->> 'in_progress')::int, 2, 'reserved + completed');
select is((public.admin_license_overview(:'project_a') ->> 'available')::int, 2, 'available unchanged after revoke');
select is(public.admin_license_overview(:'project_b') -> 'license', 'null'::jsonb, 'project without license');
select is((public.admin_license_overview(:'project_b') ->> 'available')::int, 0, 'project without license: available 0');
select is((public.admin_client_equipment(:'org_a') -> 'controllers' -> 1 ->> 'open_permits')::int, 0, 'revoked RC-B: 0 open permits');

select is(jsonb_array_length(public.admin_client_pilots(:'org_a')), 1, 'one pilot in org_a');
select is((public.admin_client_pilots(:'org_a') -> 0 ->> 'flight_seconds')::int, 4500, 'pilot hours: all of them');
select is((public.admin_client_pilots(:'org_a') -> 0 ->> 'license_number'), 'AFAC-1', 'license number');
select is((public.admin_client_pilots(:'org_a') -> 0 ->> 'email'), 'pilot_a@w.test', 'pilot email');
select is((public.admin_client_pilots(:'org_a') -> 0 -> 'projects'),
  jsonb_build_array(jsonb_build_object('id', :'project_a'::uuid, 'name', 'Proyecto A')), 'pilot projects: only this client');

select is((public.admin_client_overview(:'org_a') -> 'totals' ->> 'client_flight_seconds')::int, 3600, 'client hours: its projects only');
select is((public.admin_client_overview(:'org_a') ->> 'service_mode'), 'full_platform', 'default full_platform');
select is(jsonb_array_length(public.admin_client_overview(:'org_a') -> 'projects'), 1, 'org_a: one project');
select is((public.admin_client_overview(:'org_a') -> 'projects' -> 0 ->> 'available')::int, 2, 'project available');
select is((public.admin_client_overview(:'org_a') -> 'projects' -> 0 -> 'license' ->> 'package'), 'b_integral', 'project license package');
select is((public.admin_client_overview(:'org_a') -> 'totals' ->> 'available_active')::int, 2, 'available of active licenses');
select is((public.admin_client_overview(:'org_a') -> 'totals' ->> 'active_controllers')::int, 1, 'one active controller after revoke');
select is((public.admin_client_overview(:'org_a') -> 'totals' ->> 'pilots')::int, 1, 'one pilot');
select is((public.admin_client_overview(:'org_b') -> 'projects' -> 0 -> 'license'), 'null'::jsonb, 'org_b project without license');

-- 'AC-1 ' (espacio al final) es el mismo dron que 'AC-1'
select tests.logout();
insert into public.pilot_flight_logs (id, user_id, seconds, started_at, source, project_id, aircraft_serial)
  values (gen_random_uuid(), :'pilot_a', 60, '2026-12-01T16:00:00Z', 'app', :'project_a', 'AC-1 ');
select tests.login_as(:'admin');
select is(jsonb_array_length(public.admin_client_equipment(:'org_a') -> 'drones'), 2, 'trailing space: same drone');
select is((select array_agg(d ->> 'aircraft_serial' order by d ->> 'aircraft_serial')
           from jsonb_array_elements(public.admin_client_equipment(:'org_a') -> 'drones') d),
          array['AC-1','AC-2'], 'client drones: no AC-9, no AC-0');
-- last_seen_at: AC-2 solo aparece en un registro de vuelo; AC-1 toma el más reciente entre uso y registro
select is((select (d ->> 'last_seen_at')::timestamptz
           from jsonb_array_elements(public.admin_client_equipment(:'org_a') -> 'drones') d where d ->> 'aircraft_serial' = 'AC-2'),
          '2026-12-01T10:00:00Z'::timestamptz, 'drone last_seen_at from flight log');
select is((select (d ->> 'last_seen_at')::timestamptz
           from jsonb_array_elements(public.admin_client_equipment(:'org_a') -> 'drones') d where d ->> 'aircraft_serial' = 'AC-1'),
          greatest(now(), '2026-12-01T16:00:00Z'::timestamptz), 'drone last_seen_at: latest of usage and flight log');
select tests.logout();
update public.license_controllers set last_seen_at = '2026-12-05T08:00:00Z' where id = :'ctrl_a';
select tests.login_as(:'admin');
select is((public.admin_client_equipment(:'org_a') -> 'controllers' -> 0 ->> 'last_seen_at')::timestamptz,
  '2026-12-05T08:00:00Z'::timestamptz, 'controller last_seen_at');

-- restaurar: con RC-A activo y máximo 2 hay espacio
select lives_ok(format('select public.admin_restore_controller(%L)', :'ctrl_b'), 'restore B');
select is((select revoked_at from public.license_controllers where id = :'ctrl_b'), null, 'B is active again');
select is((select status::text from public.license_leases where id = :'lease_b'), 'forfeited', 'restoring does not reopen the lease');
select lives_ok(format('select public.admin_restore_controller(%L)', :'ctrl_b'), 'restoring an active controller does nothing');
select tests.logout();

update public.licenses set max_controllers = 1 where project_id = :'project_a';  -- como postgres

select tests.login_as(:'admin');
select public.admin_revoke_controller(:'ctrl_b');
select throws_ok(format('select public.admin_restore_controller(%L)', :'ctrl_b'), 'P0001', 'controller_limit', 'no free slot');
select isnt((select revoked_at from public.license_controllers where id = :'ctrl_b'), null, 'B stays revoked');

-- service_mode: el admin lo cambia
select is(tests.affected(format('update public.organizations set service_mode = ''app_only'' where id = %L', :'org_a')), 1::bigint,
  'admin edits service_mode');
select tests.logout();
select ok(exists(select 1 from public.change_log
    where table_name = 'organizations' and action = 'update' and row_id = :'org_a'::uuid and actor_id = :'admin'::uuid
      and old ->> 'service_mode' = 'full_platform' and new ->> 'service_mode' = 'app_only'),
  'service_mode change reaches the activity log');

-- Permisos: ni personal ni cliente ni piloto llaman las RPC de admin
select tests.login_as(:'tech_a');
select throws_ok(format('select public.admin_license_overview(%L)', :'project_a'), '42501', 'not_allowed', 'tech_a: license_overview');
select throws_ok(format('select public.admin_client_overview(%L)', :'org_a'), '42501', 'not_allowed', 'tech_a: client_overview');
select throws_ok(format('select public.admin_client_pilots(%L)', :'org_a'), '42501', 'not_allowed', 'tech_a: client_pilots');
select throws_ok(format('select public.admin_client_equipment(%L)', :'org_a'), '42501', 'not_allowed', 'tech_a: client_equipment');
select throws_ok(format('select public.admin_revoke_controller(%L)', :'ctrl_a'), '42501', 'not_allowed', 'tech_a: revoke');
select throws_ok(format('select public.admin_restore_controller(%L)', :'ctrl_b'), '42501', 'not_allowed', 'tech_a: restore');
select tests.logout();

select tests.login_as(:'mgr_a');
select throws_ok(format('select public.admin_license_overview(%L)', :'project_a'), '42501', 'not_allowed', 'mgr_a: license_overview');
select throws_ok(format('select public.admin_client_overview(%L)', :'org_a'), '42501', 'not_allowed', 'mgr_a: client_overview');
select throws_ok(format('select public.admin_client_pilots(%L)', :'org_a'), '42501', 'not_allowed', 'mgr_a: client_pilots');
select throws_ok(format('select public.admin_client_equipment(%L)', :'org_a'), '42501', 'not_allowed', 'mgr_a: client_equipment');
select throws_ok(format('select public.admin_revoke_controller(%L)', :'ctrl_a'), '42501', 'not_allowed', 'mgr_a: revoke');
select throws_ok(format('select public.admin_restore_controller(%L)', :'ctrl_b'), '42501', 'not_allowed', 'mgr_a: restore');
select is(tests.affected(format('update public.organizations set service_mode = ''full_platform'' where id = %L', :'org_a')), 0::bigint,
  'mgr_a cannot edit service_mode');
select tests.logout();

select tests.login_as(:'pilot_a');
select throws_ok(format('select public.admin_license_overview(%L)', :'project_a'), '42501', 'not_allowed', 'pilot_a: license_overview');
select throws_ok(format('select public.admin_client_overview(%L)', :'org_a'), '42501', 'not_allowed', 'pilot_a: client_overview');
select throws_ok(format('select public.admin_client_pilots(%L)', :'org_a'), '42501', 'not_allowed', 'pilot_a: client_pilots');
select throws_ok(format('select public.admin_client_equipment(%L)', :'org_a'), '42501', 'not_allowed', 'pilot_a: client_equipment');
select throws_ok(format('select public.admin_revoke_controller(%L)', :'ctrl_a'), '42501', 'not_allowed', 'pilot_a: revoke');
select throws_ok(format('select public.admin_restore_controller(%L)', :'ctrl_b'), '42501', 'not_allowed', 'pilot_a: restore');
select tests.logout();

-- El cambio del admin sigue en pie (mgr_a no lo pisó)
select is((select service_mode::text from public.organizations where id = :'org_a'), 'app_only', 'service_mode stays app_only');

-- available_active solo suma licencias activas: un segundo proyecto de A con licencia suspendida no cuenta
insert into public.projects (organization_id, name, code) values (:'org_a', 'Proyecto A2', 'PA2') returning id as project_a2 \gset
insert into public.project_sites (project_id, site_id) values (:'project_a2', :'site_a');
insert into public.licenses (project_id, package, machines_total, max_controllers, status)
  values (:'project_a2', 'a_one_stop', 7, 1, 'suspended');
-- Un uso con dron en la licencia de otro cliente (B) no debe aparecer en los equipos de A
insert into public.assets (organization_id, site_id, kind, name) values
  (:'org_b', :'site_b', 'wind_turbine', 'WTG-02'), (:'org_b', :'site_b', 'wind_turbine', 'WTG-03');
insert into public.licenses (project_id, package, machines_total, max_controllers)
  values (:'project_b', 'a_one_stop', 3, 1) returning id as lic_b \gset
insert into public.license_usages (license_id, project_id, asset_id, state, aircraft_serial, confirmed_at)
  values (:'lic_b', :'project_b', (select id from public.assets where organization_id = :'org_b' limit 1), 'confirmed', 'AC-B', now());
select tests.login_as(:'admin');
select is((select (p ->> 'available')::int from jsonb_array_elements(public.admin_client_overview(:'org_a') -> 'projects') p
           where p ->> 'project_id' = :'project_a2'), 7, 'suspended license still shows its own available');
select is((public.admin_client_overview(:'org_a') -> 'totals' ->> 'available_active')::int,
  (public.admin_license_overview(:'project_a') ->> 'available')::int, 'available_active ignores the suspended license');
select ok(not exists(select 1 from jsonb_array_elements(public.admin_client_equipment(:'org_a') -> 'drones') d
                     where d ->> 'aircraft_serial' = 'AC-B'), 'drones from another client usages are excluded');
select ok(exists(select 1 from jsonb_array_elements(public.admin_client_equipment(:'org_b') -> 'drones') d
                 where d ->> 'aircraft_serial' = 'AC-B'), 'drone from usages shows up for its own client');
select tests.logout();

select * from finish();
rollback;
