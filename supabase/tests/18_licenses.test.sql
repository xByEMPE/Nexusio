begin;
\ir helpers.psql
select plan(36);

select w ->> 'org_a' as org_a, w ->> 'project_a' as project_a, w ->> 'project_b' as project_b,
  w ->> 'asset_a' as asset_a, w ->> 'site_a' as site_a, w ->> 'org_b' as org_b,
  w ->> 'admin' as admin, w ->> 'tech_a' as tech_a, w ->> 'mgr_a' as mgr_a, w ->> 'mgr_b' as mgr_b
from (select tests.make_world() as w) s \gset

select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a');

insert into public.assets (organization_id, site_id, kind, name) values
  (:'org_a', :'site_a', 'wind_turbine', 'WTG-02'),
  (:'org_a', :'site_a', 'wind_turbine', 'WTG-03'),
  (:'org_a', :'site_a', 'wind_turbine', 'WTG-04');
select id as wtg2 from public.assets where name = 'WTG-02' and site_id = :'site_a' \gset
select id as wtg3 from public.assets where name = 'WTG-03' and site_id = :'site_a' \gset
select id as wtg4 from public.assets where name = 'WTG-04' and site_id = :'site_a' \gset

insert into public.licenses (project_id, package, machines_total, max_controllers)
  values (:'project_a', 'b_integral', 4, 2) returning id as lic \gset

-- Filas de apoyo (se borran tras las lecturas) para que las negaciones del piloto sean significativas
insert into public.license_controllers (license_id, rc_serial, install_id) values (:'lic', 'RC-SEED', gen_random_uuid());
insert into public.license_leases (license_id, rc_serial, install_id, permits) values (:'lic', 'RC-SEED', gen_random_uuid(), 0) returning id as seed_lease \gset
insert into public.license_usages (license_id, project_id, asset_id, state) values (:'lic', :'project_a', :'asset_a', 'reserved');
insert into public.license_events (client_event_id, license_id, type) values (gen_random_uuid(), :'lic', 'reserved');

-- Lectura y escritura por rol
select tests.login_as(:'pilot_a');
select is((select count(*) from public.licenses), 1::bigint, 'pilot_a lee la licencia de su proyecto');
select is((select count(*) from public.license_controllers), 0::bigint, 'pilot_a no lee controles');
select is((select count(*) from public.license_leases), 0::bigint, 'pilot_a no lee lotes');
select is((select count(*) from public.license_usages), 0::bigint, 'pilot_a no lee usos');
select is((select count(*) from public.license_events), 0::bigint, 'pilot_a no lee eventos');
select is(tests.affected('update public.licenses set machines_total = 99'), 0::bigint, 'pilot_a no edita la licencia');
select throws_ok(format('insert into public.license_usages (license_id, project_id, asset_id, state) values (%L, %L, %L, ''reserved'')', :'lic', :'project_a', :'asset_a'),
  '42501', null, 'pilot_a no inserta usos');
select throws_ok(format('select public.license_release_forfeited(%L)', gen_random_uuid()), '42501', null, 'pilot_a no libera lotes perdidos');
select tests.logout();
select tests.login_as(:'admin');
select ok((select count(*) from public.license_controllers) > 0, 'admin lee controles');
select ok((select count(*) from public.license_leases) > 0, 'admin lee lotes');
select ok((select count(*) from public.license_usages) > 0, 'admin lee usos');
select ok((select count(*) from public.license_events) > 0, 'admin lee eventos');
select tests.logout();
delete from public.license_events;
delete from public.license_usages;
delete from public.license_leases;
delete from public.license_controllers;
select tests.login_as(:'tech_a');
select is((select count(*) from public.licenses), 1::bigint, 'tech_a lee la licencia de su proyecto');
select tests.logout();
select tests.login_as(:'mgr_a');
select is((select count(*) from public.licenses), 0::bigint, 'mgr_a no lee licencias');
select tests.logout();
select tests.login_as(:'mgr_b');
select is((select count(*) from public.licenses), 0::bigint, 'mgr_b no lee licencias');
select tests.logout();

-- Admin
select tests.login_as(:'admin');
select lives_ok(format('insert into public.licenses (project_id, package, machines_total, max_controllers) values (%L, ''a_one_stop'', 10, 1)', :'project_b'), 'admin crea una licencia de Proyecto B');
select is(tests.affected(format('update public.licenses set machines_total = 12 where project_id = %L', :'project_b')), 1::bigint, 'admin edita la licencia');
select lives_ok(format('insert into public.license_controllers (license_id, rc_serial, install_id) select id, ''RC-1'', gen_random_uuid() from public.licenses where project_id = %L', :'project_b'), 'admin crea un control');
select throws_ok(format('insert into public.licenses (project_id, package, machines_total, max_controllers) values (%L, ''a_one_stop'', 1, 1)', :'project_a'), '23505', null, 'una sola licencia por proyecto');
select is((select count(*) from public.change_log where table_name = 'licenses' and action = 'insert' and project_id = :'project_b'::uuid), 1::bigint, 'la licencia queda en change_log');
select tests.logout();

-- Saldo
select is(private.license_available(:'lic'), 4, 'sin nada, saldo = total');
insert into public.license_leases (license_id, rc_serial, install_id, permits) values (:'lic', 'RC-1', gen_random_uuid(), 3) returning id as lease \gset
insert into public.license_usages (license_id, project_id, asset_id, state, lease_id, method)
  values (:'lic', :'project_a', :'asset_a', 'reserved', :'lease', 'three_stop') returning id as u1 \gset
select throws_ok(format('insert into public.license_usages (license_id, project_id, asset_id, state, lease_id) values (%L, %L, %L, ''reserved'', %L)',
  (select id from public.licenses where project_id = :'project_b'), :'project_b', :'wtg3', :'lease'), '23503', null, 'un uso no usa el lote de otra licencia');
select is(private.lease_consumed(:'lease'), 1, 'un uso consume del lote');
select is(private.license_available(:'lic'), 1, 'lote abierto de 3 con 1 uso: 4 - 1 - 2 = 1');
update public.license_leases set status = 'forfeited' where id = :'lease';
select is(private.license_available(:'lic'), 1, 'un lote perdido sigue reteniendo permisos');
insert into public.license_leases (license_id, rc_serial, install_id, permits) values (:'lic', 'RC-2', gen_random_uuid(), 0) returning id as lease2 \gset
select tests.login_as(:'admin');
select is(public.license_release_forfeited(:'lease'), 2, 'admin libera 2 permisos del lote perdido');
select throws_ok(format('select public.license_release_forfeited(%L)', :'lease2'), 'P0001', null, 'no se libera un lote abierto');
select tests.logout();
select is(private.license_available(:'lic'), 3, 'tras liberar, saldo = 4 - 1 - 0 = 3');
insert into public.license_usages (license_id, project_id, asset_id, state) values (:'lic', :'project_a', :'wtg2', 'completed');
select is(private.license_available(:'lic'), 2, 'un uso sin lote descuenta 1');

-- Liberar reserva
select tests.login_as(:'admin');
select lives_ok(format('select public.license_release_reservation(%L)', :'u1'), 'admin libera una reserva');
select is((select count(*) from public.license_usages where id = :'u1'), 0::bigint, 'la reserva liberada se borra');
select throws_ok(format('select public.license_release_reservation(%L)', (select id from public.license_usages where asset_id = :'wtg2')), 'P0001', 'usage_not_reserved', 'no se libera un uso completado');
select tests.logout();

-- Estado
delete from public.license_usages;
insert into public.license_usages (license_id, project_id, asset_id, state) values
  (:'lic', :'project_a', :'asset_a', 'confirmed'), (:'lic', :'project_a', :'wtg2', 'confirmed'),
  (:'lic', :'project_a', :'wtg3', 'confirmed'), (:'lic', :'project_a', :'wtg4', 'confirmed');
select private.license_refresh_status(:'lic');
select is((select status::text from public.licenses where id = :'lic'), 'finished', 'con todas confirmadas la licencia termina');

-- can_fly_project
select tests.login_as(:'pilot_a');
select ok(private.can_fly_project(:'project_a'), 'pilot_a puede volar el proyecto A');
select tests.logout();
select tests.login_as(:'tech_a');
select ok(private.can_fly_project(:'project_a'), 'tech_a puede volar el proyecto A');
select tests.logout();
select tests.login_as(:'mgr_a');
select ok(not private.can_fly_project(:'project_a'), 'mgr_a no puede volar el proyecto A');
select tests.logout();

select * from finish();
rollback;
