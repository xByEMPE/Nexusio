begin;
\ir helpers.psql
select plan(69);

select w ->> 'org_a' as org_a, w ->> 'org_b' as org_b, w ->> 'project_a' as project_a, w ->> 'project_b' as project_b,
  w ->> 'site_a' as site_a, w ->> 'asset_a' as asset_a, w ->> 'asset_b' as asset_b,
  w ->> 'admin' as admin, w ->> 'mgr_a' as mgr_a
from (select tests.make_world() as w) s \gset

select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a');
select tests.create_user('pilot_b@w.test') as pilot_b \gset
select tests.add_member(:'org_b', :'pilot_b', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values (:'project_b', :'pilot_b');

insert into public.assets (organization_id, site_id, kind, name) values
  (:'org_a', :'site_a', 'wind_turbine', 'WTG-02'),
  (:'org_a', :'site_a', 'wind_turbine', 'WTG-03'),
  (:'org_a', :'site_a', 'wind_turbine', 'WTG-04');
select id as wtg2 from public.assets where name = 'WTG-02' and site_id = :'site_a' \gset
select id as wtg3 from public.assets where name = 'WTG-03' and site_id = :'site_a' \gset
select id as wtg4 from public.assets where name = 'WTG-04' and site_id = :'site_a' \gset

insert into public.licenses (project_id, package, machines_total, max_controllers, lease_size)
  values (:'project_a', 'b_integral', 4, 2, 3) returning id as lic \gset

select gen_random_uuid() as i1, gen_random_uuid() as i2, gen_random_uuid() as i3, gen_random_uuid() as i9 \gset

-- Eventos y reportes como los manda la app
create function tests.lic_ev(p_asset uuid, p_type text, p_method text, p_id uuid default gen_random_uuid()) returns jsonb
language sql as $$
  select jsonb_build_object('client_event_id', p_id, 'asset_id', p_asset, 'type', p_type, 'method', p_method,
    'at', now(), 'aircraft_serial', 'AC-1');
$$;
create function tests.lic_report(p_lease uuid, variadic p_events jsonb[]) returns jsonb language sql as $$
  select jsonb_build_object('lease_id', p_lease, 'events', to_jsonb(p_events));
$$;
grant execute on function tests.lic_ev(uuid, text, text, uuid), tests.lic_report(uuid, jsonb[]) to authenticated;

-- 1. Acceso y estado de la licencia
select tests.login_anon();
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L)', :'project_a', :'i1'), '42501', null, 'anon no llama a license_sync');
select tests.logout();
select tests.login_as(:'pilot_b');
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L)', :'project_b', :'i1'), 'P0001', 'license_missing', 'proyecto sin licencia: license_missing');
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L)', :'project_a', :'i1'), 'P0001', 'forbidden_project', 'pilot_b no vuela el Proyecto A');
select tests.logout();
select tests.login_as(:'mgr_a');
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L)', :'project_a', :'i1'), 'P0001', 'forbidden_project', 'mgr_a no vuela el Proyecto A');
select tests.logout();
update public.licenses set status = 'suspended' where id = :'lic';
select tests.login_as(:'pilot_a');
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L)', :'project_a', :'i1'), 'P0001', 'license_inactive', 'licencia suspendida: license_inactive');
select tests.logout();
update public.licenses set status = 'active' where id = :'lic';
select is((select count(*) from public.license_controllers where license_id = :'lic'), 0::bigint, 'los rechazos no registran controles');

-- 2. Primer lote y reintento sin reporte
select tests.login_as(:'pilot_a');
select public.license_sync(:'project_a', 'RC1', :'i1', null, 'Control 1') as r \gset
select tests.logout();
select is(:'r'::jsonb -> 'report', 'null'::jsonb, 'sin reporte, report = null');
select is((:'r'::jsonb -> 'lease') - 'lease_id' - 'issued_at',
  jsonb_build_object('v', 1, 'license_id', :'lic'::text, 'project_id', :'project_a'::text, 'package', 'b_integral',
    'rc_serial', 'RC1', 'install_id', :'i1'::text, 'permits', 3, 'machines_total', 4, 'machines_used', 0,
    'available', 1, 'held', '[]'::jsonb),
  'RC1/I1 recibe un lote de 3 y quedan 1 disponible');
select ok((:'r'::jsonb #>> '{lease,issued_at}')::timestamptz is not null, 'el lote trae issued_at');
select :'r'::jsonb #>> '{lease,lease_id}' as lease1 \gset
select is((select count(*) from public.license_controllers where license_id = :'lic' and rc_serial = 'RC1'
  and install_id = :'i1' and label = 'Control 1' and last_seen_at is not null and revoked_at is null), 1::bigint, 'RC1 queda registrado');
select tests.login_as(:'pilot_a');
select public.license_sync(:'project_a', 'RC1', :'i1') as r \gset
select tests.logout();
select is(:'r'::jsonb #>> '{lease,lease_id}', :'lease1', 'repetir sin reporte devuelve el mismo lote');
select is((:'r'::jsonb #>> '{lease,available}')::int, 1, 'repetir no cambia el saldo');
select is((select count(*) from public.license_leases where license_id = :'lic'), 1::bigint, 'repetir no emite otro lote');

-- 3. Segundo control, límite y revocación
select tests.login_as(:'pilot_a');
select public.license_sync(:'project_a', 'RC2', :'i2') as r \gset
select tests.logout();
select is((:'r'::jsonb #>> '{lease,permits}')::int, 1, 'RC2/I2 recibe el único permiso que queda');
select is((:'r'::jsonb #>> '{lease,available}')::int, 0, 'tras dos lotes el saldo es 0 exacto');
select :'r'::jsonb #>> '{lease,lease_id}' as lease2 \gset
select tests.login_as(:'pilot_a');
select throws_ok(format('select public.license_sync(%L, ''RC3'', %L)', :'project_a', :'i3'), 'P0001', 'controller_limit', 'un tercer control: controller_limit');
select tests.logout();
select tests.login_as(:'admin');
select is(tests.affected(format('update public.license_controllers set revoked_at = now() where license_id = %L and rc_serial = ''RC2''', :'lic')),
  1::bigint, 'admin revoca RC2');
select tests.logout();
select tests.login_as(:'pilot_a');
select throws_ok(format('select public.license_sync(%L, ''RC2'', %L)', :'project_a', :'i2'), 'P0001', 'controller_revoked', 'RC2 revocado: controller_revoked');
select tests.logout();

-- 4. Misma RC desde otra instalación
select tests.login_as(:'pilot_a');
select public.license_sync(:'project_a', 'RC1', :'i9') as r \gset
select tests.logout();
select :'r'::jsonb #>> '{lease,lease_id}' as lease9 \gset
select is((select status::text from public.license_leases where id = :'lease1'), 'forfeited', 'el lote de I1 queda perdido');
select isnt(:'lease9'::uuid, :'lease1'::uuid, 'I9 recibe un lote nuevo');
select is((:'r'::jsonb #>> '{lease,permits}')::int, 0, 'el lote nuevo trae 0 permisos');
select is((:'r'::jsonb #>> '{lease,available}')::int, 0, 'el saldo sigue en 0');
select is((select install_id from public.license_controllers where license_id = :'lic' and rc_serial = 'RC1'), :'i9'::uuid, 'el control pasa a I9');

-- 5. Reportes: solo del lote propio; un lote perdido sí acepta reportes
select tests.login_as(:'pilot_a');
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L, %L)', :'project_a', :'i9',
  tests.lic_report(:'lease1', tests.lic_ev(:'asset_a', 'reserved', 'one_stop'))), 'P0001', 'lease_not_found', 'RC1/I9 no reporta el lote de I1');
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L, %L)', :'project_a', :'i1',
  tests.lic_report(:'lease2', tests.lic_ev(:'asset_a', 'reserved', 'one_stop'))), 'P0001', 'lease_not_found', 'RC1 no reporta el lote de RC2');
select public.license_sync(:'project_a', 'RC1', :'i1', tests.lic_report(:'lease1', tests.lic_ev(:'asset_a', 'reserved', 'one_stop'))) as r \gset
select tests.logout();
select is(:'r'::jsonb -> 'report', '{"applied": 1, "duplicates": 0, "anomalies": 0, "returned": 0}'::jsonb, 'el reporte del lote perdido se aplica');
select is((select count(*) from public.license_usages where license_id = :'lic' and asset_id = :'asset_a' and lease_id = :'lease1'
  and project_id = :'project_a' and state = 'reserved' and rc_serial = 'RC1' and method = 'one_stop' and aircraft_serial = 'AC-1'
  and reserved_at is not null and completed_at is null and confirmed_at is null), 1::bigint, 'el uso se crea con el lote perdido');
select is((select status::text from public.license_leases where id = :'lease1'), 'forfeited', 'el lote perdido sigue forfeited');
select is((select permits - private.lease_consumed(id) - returned from public.license_leases where id = :'lease1'), 2, 'su sobrante baja en 1');
select is((:'r'::jsonb #>> '{lease,available}')::int, 0, 'el saldo no cambia');
select is((select status::text from public.license_leases where id = :'lease9'), 'forfeited', 'gana la última instalación: el lote de I9 queda perdido');
select ok(:'r'::jsonb #>> '{lease,install_id}' = :'i1' and :'r'::jsonb #>> '{lease,lease_id}' not in (:'lease1', :'lease9'), 'I1 recibe un lote nuevo');
select is(:'r'::jsonb #> '{lease,held}', jsonb_build_array(jsonb_build_object('asset_id', :'asset_a'::text, 'state', 'reserved')), 'held trae el uso');

-- Bloque aparte: licencia limpia, RC2 sin revocar
delete from public.license_events where license_id = :'lic';
delete from public.license_usages where license_id = :'lic';
delete from public.license_leases where license_id = :'lic';
delete from public.license_controllers where license_id = :'lic';

-- 6. Reporte idempotente de RC2
select tests.login_as(:'pilot_a');
select public.license_sync(:'project_a', 'RC1', :'i1') as r \gset
select :'r'::jsonb #>> '{lease,lease_id}' as lease_a \gset
select public.license_sync(:'project_a', 'RC2', :'i2') as r \gset
select tests.logout();
select :'r'::jsonb #>> '{lease,lease_id}' as lease2 \gset
select is((:'r'::jsonb #>> '{lease,permits}')::int, 1, 'RC2 recibe 1 permiso');
select gen_random_uuid() as e1 \gset
select tests.lic_report(:'lease2', tests.lic_ev(:'wtg2', 'reserved', 'three_stop', :'e1'),
  tests.lic_ev(:'wtg2', 'completed', 'three_stop'), tests.lic_ev(:'wtg2', 'reserved', 'three_stop', :'e1')) as rep6 \gset
select tests.login_as(:'pilot_a');
select public.license_sync(:'project_a', 'RC2', :'i2', :'rep6') as r \gset
select tests.logout();
select is(:'r'::jsonb -> 'report', '{"applied": 2, "duplicates": 1, "anomalies": 0, "returned": 0}'::jsonb, 'reserved + completed + repetido: 2 aplicados, 1 duplicado');
select is((select count(*) from public.license_usages where license_id = :'lic' and asset_id = :'wtg2' and lease_id = :'lease2'
  and state = 'completed' and reserved_at is not null and completed_at is not null and confirmed_at is null), 1::bigint, 'paquete B: el uso queda completed');
select is((select count(*) from public.license_leases where id = :'lease2' and status = 'closed' and returned = 0 and closed_at is not null),
  1::bigint, 'el lote de RC2 cierra con returned = 0');
select is((select count(*) from public.license_events where license_id = :'lic'), 2::bigint, 'la bitácora guarda 2 eventos');
select isnt(:'r'::jsonb #>> '{lease,lease_id}', :'lease2', 'RC2 recibe un lote nuevo');
select :'r'::jsonb #>> '{lease,lease_id}' as lease2b \gset
select tests.login_as(:'pilot_a');
select public.license_sync(:'project_a', 'RC2', :'i2', :'rep6') as r \gset
select tests.logout();
select is(:'r'::jsonb -> 'report', '{"applied": 0, "duplicates": 3, "anomalies": 0, "returned": 0}'::jsonb, 'reintento del mismo reporte: todo duplicado');
select is(:'r'::jsonb #>> '{lease,lease_id}', :'lease2b', 'el reintento devuelve el mismo lote nuevo');
select is((select count(*) from public.license_usages where license_id = :'lic'), 1::bigint, 'el reintento no crea usos');

-- 8. Turbina de otro proyecto
select tests.login_as(:'pilot_a');
select public.license_sync(:'project_a', 'RC1', :'i1', tests.lic_report(:'lease_a', tests.lic_ev(:'asset_b', 'reserved', 'one_stop'))) as r \gset
select tests.logout();
select is(:'r'::jsonb -> 'report', '{"applied": 1, "duplicates": 0, "anomalies": 1, "returned": 3}'::jsonb, 'el evento ajeno cuenta como anomalía');
select is((select count(*) from public.license_events where license_id = :'lic' and asset_id = :'asset_b' and anomaly = 'asset_other_project'),
  1::bigint, 'el evento se guarda con asset_other_project');
select is((select count(*) from public.license_usages where asset_id = :'asset_b'), 0::bigint, 'y no crea uso');

-- Bloque aparte: licencia limpia
delete from public.license_events where license_id = :'lic';
delete from public.license_usages where license_id = :'lic';
delete from public.license_leases where license_id = :'lic';
delete from public.license_controllers where license_id = :'lic';

-- 9. Dos controles sin red empiezan la misma turbina
select tests.login_as(:'pilot_a');
select public.license_sync(:'project_a', 'RC1', :'i1') as r \gset
select :'r'::jsonb #>> '{lease,lease_id}' as lease_a \gset
select public.license_sync(:'project_a', 'RC2', :'i2') as r \gset
select :'r'::jsonb #>> '{lease,lease_id}' as lease_b \gset
select public.license_sync(:'project_a', 'RC1', :'i1', tests.lic_report(:'lease_a', tests.lic_ev(:'wtg3', 'reserved', 'one_stop'))) as r \gset
select public.license_sync(:'project_a', 'RC2', :'i2', tests.lic_report(:'lease_b', tests.lic_ev(:'wtg3', 'reserved', 'three_stop'))) as r \gset
select tests.logout();
select is((select count(*) from public.license_usages where license_id = :'lic' and asset_id = :'wtg3'), 1::bigint, 'un solo uso por turbina');
select is((select lease_id from public.license_usages where license_id = :'lic' and asset_id = :'wtg3'), :'lease_a'::uuid, 'el uso es del primer reporte');
select is(:'r'::jsonb -> 'report', '{"applied": 1, "duplicates": 0, "anomalies": 0, "returned": 1}'::jsonb, 'el segundo reporte devuelve su permiso');
select is((select returned = permits from public.license_leases where id = :'lease_b' and status = 'closed'), true, 'el segundo lote cierra con returned = permits');
select is((:'r'::jsonb #>> '{lease,permits}')::int, 1, 'RC2 recibe 1 permiso (4 = 1 uso + 2 de RC1 + 1)');
select is((:'r'::jsonb #>> '{lease,available}')::int, 0, 'saldo exacto en 0');
select :'r'::jsonb #>> '{lease,lease_id}' as lease_b2 \gset

-- Un control revocado con reporte pendiente: el reporte se guarda y no recibe lote
update public.license_controllers set revoked_at = now() where license_id = :'lic' and rc_serial = 'RC2';
select tests.login_as(:'pilot_a');
select public.license_sync(:'project_a', 'RC2', :'i2', tests.lic_report(:'lease_b2', tests.lic_ev(:'wtg4', 'reserved', 'three_stop'))) as r \gset
select tests.logout();
select is((:'r'::jsonb) - 'report', '{"lease": null, "refused": "controller_revoked"}'::jsonb, 'RC2 revocado no recibe lote');
select is((select count(*) from public.license_usages where license_id = :'lic' and asset_id = :'wtg4' and lease_id = :'lease_b2'), 1::bigint,
  'pero su reporte se guarda');
select is((select status::text from public.license_leases where id = :'lease_b2'), 'closed', 'y su lote cierra');

-- 10. Entradas inválidas
select tests.login_as(:'pilot_a');
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L, %L)', :'project_a', :'i1', jsonb_build_object('lease_id', :'lease_a'::text)),
  '22023', 'report_invalid', 'reporte sin events');
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L, %L)', :'project_a', :'i1',
  tests.lic_report(:'lease_a', tests.lic_ev(:'wtg4', 'x', 'one_stop'))), '22023', 'report_invalid', 'evento con type = x');
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L, %L)', :'project_a', :'i1',
  tests.lic_report(:'lease_a', tests.lic_ev(:'wtg4', 'reserved', 'zigzag'))), '22023', 'report_invalid', 'evento con método desconocido');
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L, %L)', :'project_a', :'i1',
  tests.lic_report(:'lease_a', tests.lic_ev(:'wtg4', 'reserved', 'one_stop') || '{"client_event_id": "nope"}')), '22023', 'report_invalid', 'evento con id que no es uuid');
select throws_ok(format('select public.license_sync(%L, '''', %L)', :'project_a', :'i1'), '22023', null, 'rc_serial vacío: 22023');
select throws_ok(format('select public.license_sync(%L, ''RC1'', null)', :'project_a'), '22023', null, 'sin install_id: 22023');
select tests.logout();

-- 7. Paquete A (one_stop): completed confirma; método fuera del paquete es anomalía
insert into public.projects (organization_id, name, code) values (:'org_a', 'Proyecto C', 'PC') returning id as project_c \gset
insert into public.project_sites (project_id, site_id) values (:'project_c', :'site_a');
insert into public.project_assignments (project_id, user_id) values (:'project_c', :'pilot_a');
insert into public.licenses (project_id, package, machines_total, max_controllers, lease_size)
  values (:'project_c', 'a_one_stop', 4, 1, 4) returning id as lic_c \gset
select tests.login_as(:'pilot_a');
select public.license_sync(:'project_c', 'RC1', :'i1') as r \gset
select :'r'::jsonb #>> '{lease,lease_id}' as lease_c \gset
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L, %L)', :'project_a', :'i1',
  tests.lic_report(:'lease_c', tests.lic_ev(:'wtg4', 'reserved', 'one_stop'))), 'P0001', 'lease_not_found', 'un lote de otra licencia: lease_not_found');
select public.license_sync(:'project_c', 'RC1', :'i1', tests.lic_report(:'lease_c',
  tests.lic_ev(:'asset_a', 'completed', 'one_stop'), tests.lic_ev(:'wtg2', 'reserved', 'three_stop'))) as r \gset
select tests.logout();
select is(:'r'::jsonb -> 'report', '{"applied": 2, "duplicates": 0, "anomalies": 1, "returned": 2}'::jsonb, 'paquete A: 2 aplicados, 1 anomalía');
select is((select count(*) from public.license_usages where license_id = :'lic_c' and asset_id = :'asset_a' and state = 'confirmed'
  and project_id = :'project_c' and reserved_at is not null and completed_at is not null and confirmed_at is not null), 1::bigint, 'paquete A: completed deja el uso confirmed');
select is((select count(*) from public.license_events where license_id = :'lic_c' and asset_id = :'wtg2' and anomaly = 'method_not_in_package'),
  1::bigint, 'three_stop en paquete one_stop: method_not_in_package');
select is((select count(*) from public.license_usages where license_id = :'lic_c' and asset_id = :'wtg2' and state = 'reserved'), 1::bigint,
  'el uso fuera de paquete igual se crea');
select :'r'::jsonb #>> '{lease,lease_id}' as lease_c2 \gset

-- 11. Licencia terminada
select tests.login_as(:'pilot_a');
select public.license_sync(:'project_c', 'RC1', :'i1', tests.lic_report(:'lease_c2', tests.lic_ev(:'wtg2', 'completed', 'one_stop'),
  tests.lic_ev(:'wtg3', 'completed', 'one_stop'), tests.lic_ev(:'wtg4', 'completed', 'one_stop'))) as r \gset
select tests.logout();
select is((select count(*) from public.license_usages where license_id = :'lic_c' and state = 'confirmed'), 4::bigint, 'todas las máquinas quedan confirmed');
select is((select status::text from public.licenses where id = :'lic_c'), 'finished', 'la licencia queda finished');
select is(:'r'::jsonb, '{"report": {"applied": 3, "duplicates": 0, "anomalies": 0, "returned": 0}, "lease": null, "refused": "license_inactive"}'::jsonb,
  'el último reporte se guarda y no trae lote');
select tests.login_as(:'pilot_a');
select throws_ok(format('select public.license_sync(%L, ''RC1'', %L)', :'project_c', :'i1'), 'P0001', 'license_inactive', 'una llamada posterior da license_inactive');
select tests.logout();

select * from finish();
rollback;
