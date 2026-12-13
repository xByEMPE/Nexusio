begin;
\ir helpers.psql
select plan(38);

select w ->> 'org_a' as org_a, w ->> 'org_b' as org_b, w ->> 'project_a' as project_a, w ->> 'project_b' as project_b,
  w ->> 'asset_a' as asset_a, w ->> 'site_a' as site_a,
  w ->> 'admin' as admin, w ->> 'mgr_a' as mgr_a, w ->> 'viewer_a' as viewer_a, w ->> 'mgr_b' as mgr_b
from (select tests.make_world() as w) s \gset

-- Mismo mundo que 22: licencia, controles, lotes, usos y horas (incluida la fila manual de 300 s sin proyecto)
select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
select tests.add_member(:'org_b', :'pilot_a', 'client_pilot');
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

-- Segundo proyecto de A con licencia suspendida: no cuenta en available_active
insert into public.projects (organization_id, name, code) values (:'org_a', 'Proyecto A2', 'PA2') returning id as project_a2 \gset
insert into public.project_sites (project_id, site_id) values (:'project_a2', :'site_a');
insert into public.licenses (project_id, package, machines_total, max_controllers, status)
  values (:'project_a2', 'a_one_stop', 7, 1, 'suspended');
-- Tercer proyecto de A sin licencia: license null y números en 0
insert into public.projects (organization_id, name, code) values (:'org_a', 'Proyecto A3', 'PA3') returning id as project_a3 \gset

-- Lo que ve el admin
select tests.login_as(:'admin');
select public.admin_client_overview(:'org_a') as adm_overview \gset
select public.admin_client_pilots(:'org_a') as adm_pilots \gset
select public.admin_client_equipment(:'org_a') as adm_equipment \gset
select tests.logout();

-- Gerente: mismos números que el admin
select tests.login_as(:'mgr_a');
select is((public.portal_client_credits(:'org_a') ->> 'available_active')::int,
  (:'adm_overview'::jsonb -> 'totals' ->> 'available_active')::int, 'credits: available_active = admin');
select is((public.portal_client_credits(:'org_a') ->> 'available_active')::int, 2, 'credits: available_active = 2');
select is((select jsonb_agg(jsonb_build_object('id', p -> 'project_id', 'c', p -> 'contracted', 'u', p -> 'confirmed', 'a', p -> 'available')
             order by ord) from jsonb_array_elements(public.portal_client_credits(:'org_a') -> 'projects') with ordinality t(p, ord)),
  (select jsonb_agg(jsonb_build_object('id', p -> 'project_id', 'c', p -> 'contracted', 'u', p -> 'confirmed', 'a', p -> 'available')
             order by ord) from jsonb_array_elements(:'adm_overview'::jsonb -> 'projects') with ordinality t(p, ord)),
  'credits: per-project contracted/confirmed/available = admin, same order');
select is(public.portal_client_credits(:'org_a') -> 'projects', :'adm_overview'::jsonb -> 'projects', 'credits: projects = admin projects');
select is(jsonb_array_length(public.portal_client_credits(:'org_a') -> 'projects'), 3, 'credits: three projects');
select is((select p -> 'license' from jsonb_array_elements(public.portal_client_credits(:'org_a') -> 'projects') p
           where p ->> 'project_id' = :'project_a3'), 'null'::jsonb, 'credits: project without license has license null');
select is((select jsonb_build_object('c', p -> 'contracted', 'u', p -> 'confirmed', 'a', p -> 'available')
           from jsonb_array_elements(public.portal_client_credits(:'org_a') -> 'projects') p
           where p ->> 'project_id' = :'project_a3'), '{"c": 0, "u": 0, "a": 0}'::jsonb, 'credits: project without license numbers 0');

select is((public.portal_client_pilots(:'org_a') -> 0 ->> 'flight_seconds')::int, 4500, 'pilots: all hours of the pilot');
select is((public.portal_client_pilots(:'org_a') -> 0 ->> 'flight_seconds')::int,
  (:'adm_pilots'::jsonb -> 0 ->> 'flight_seconds')::int, 'pilots: hours = admin');
select is(public.portal_client_pilots(:'org_a') -> 0 -> 'projects',
  jsonb_build_array(jsonb_build_object('id', :'project_a'::uuid, 'name', 'Proyecto A')), 'pilots: only this client projects');

select is(jsonb_array_length(public.portal_client_equipment(:'org_a') -> 'controllers'),
  jsonb_array_length(:'adm_equipment'::jsonb -> 'controllers'), 'equipment: controller count = admin');
select is((select array_agg((c ->> 'open_permits')::int order by ord)
           from jsonb_array_elements(public.portal_client_equipment(:'org_a') -> 'controllers') with ordinality t(c, ord)),
  (select array_agg((c ->> 'open_permits')::int order by ord)
           from jsonb_array_elements(:'adm_equipment'::jsonb -> 'controllers') with ordinality t(c, ord)),
  'equipment: open_permits = admin');
select is(public.portal_client_equipment(:'org_a') -> 'drones', :'adm_equipment'::jsonb -> 'drones', 'equipment: drones = admin');
select is(public.portal_client_equipment(:'org_a') -> 'controllers' -> 1 ->> 'status', 'active', 'equipment: RC-B active');

-- Claves exactas
select is(array(select jsonb_object_keys(public.portal_client_credits(:'org_a')) order by 1),
  array['available_active','projects'], 'credits keys');
select is(array(select jsonb_object_keys(public.portal_client_credits(:'org_a') -> 'projects' -> 0) order by 1),
  array['available','confirmed','contracted','license','name','project_id'], 'credits project keys');
select is(array(select jsonb_object_keys(p -> 'license') from jsonb_array_elements(public.portal_client_credits(:'org_a') -> 'projects') p
                where p ->> 'project_id' = :'project_a' order by 1),
  array['package','status'], 'credits license keys');
select is(array(select jsonb_object_keys(public.portal_client_pilots(:'org_a') -> 0 -> 'projects' -> 0) order by 1),
  array['id','name'], 'pilot project item keys');
select is(array(select jsonb_object_keys(public.portal_client_pilots(:'org_a') -> 0) order by 1),
  array['app_device','app_last_seen_at','app_version','email','flight_seconds','full_name','is_active','is_manager',
    'license_number','projects','user_id'], 'pilot keys');
select is(array(select jsonb_object_keys(public.portal_client_equipment(:'org_a') -> 'controllers' -> 0) order by 1),
  array['activated_at','label','last_seen_at','open_permits','project_name','rc_serial','status'], 'controller keys');
select is(array(select jsonb_object_keys(public.portal_client_equipment(:'org_a') -> 'drones' -> 0) order by 1),
  array['aircraft_serial','last_seen_at'], 'drone keys');
select tests.logout();

-- Revocar RC-B como admin: el Gerente lo ve quitado
select tests.login_as(:'admin');
select public.admin_revoke_controller(:'ctrl_b');
select tests.logout();
select tests.login_as(:'mgr_a');
select is((select c ->> 'status' from jsonb_array_elements(public.portal_client_equipment(:'org_a') -> 'controllers') c
           where c ->> 'rc_serial' = 'RC-B'), 'revoked', 'equipment: revoked controller status');
select tests.logout();

-- Rechazos
select tests.login_as(:'viewer_a');
select throws_ok(format('select public.portal_client_credits(%L)', :'org_a'), '42501', null, 'viewer_a: credits');
select throws_ok(format('select public.portal_client_pilots(%L)', :'org_a'), '42501', null, 'viewer_a: pilots');
select throws_ok(format('select public.portal_client_equipment(%L)', :'org_a'), '42501', null, 'viewer_a: equipment');
select tests.logout();

select tests.login_as(:'pilot_a');
select throws_ok(format('select public.portal_client_credits(%L)', :'org_a'), '42501', null, 'pilot_a: credits');
select throws_ok(format('select public.portal_client_pilots(%L)', :'org_a'), '42501', null, 'pilot_a: pilots');
select throws_ok(format('select public.portal_client_equipment(%L)', :'org_a'), '42501', null, 'pilot_a: equipment');
select tests.logout();

select tests.login_as(:'mgr_b');
select throws_ok(format('select public.portal_client_credits(%L)', :'org_a'), '42501', null, 'mgr_b on org_a: credits');
select throws_ok(format('select public.portal_client_pilots(%L)', :'org_a'), '42501', null, 'mgr_b on org_a: pilots');
select throws_ok(format('select public.portal_client_equipment(%L)', :'org_a'), '42501', null, 'mgr_b on org_a: equipment');
select tests.logout();

select tests.login_anon();
select throws_ok(format('select public.portal_client_credits(%L)', :'org_a'), '42501', null, 'anon: credits');
select throws_ok(format('select public.portal_client_pilots(%L)', :'org_a'), '42501', null, 'anon: pilots');
select throws_ok(format('select public.portal_client_equipment(%L)', :'org_a'), '42501', null, 'anon: equipment');
select tests.logout();

-- Contrato «solo apps»: Créditos sigue funcionando para el Gerente
update public.organizations set service_mode = 'app_only' where id = :'org_a';
select tests.login_as(:'mgr_a');
select is((public.portal_client_credits(:'org_a') ->> 'available_active')::int, 2, 'app_only: mgr_a still reads credits');
select tests.logout();

-- Gerente inactivo
update public.profiles set is_active = false where id = :'mgr_a';
select tests.login_as(:'mgr_a');
select throws_ok(format('select public.portal_client_credits(%L)', :'org_a'), '42501', null, 'inactive mgr_a: credits');
select throws_ok(format('select public.portal_client_pilots(%L)', :'org_a'), '42501', null, 'inactive mgr_a: pilots');
select throws_ok(format('select public.portal_client_equipment(%L)', :'org_a'), '42501', null, 'inactive mgr_a: equipment');
select tests.logout();

select * from finish();
rollback;
