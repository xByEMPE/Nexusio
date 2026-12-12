begin;
\ir helpers.psql
select plan(22);

select w ->> 'org_a' as org_a, w ->> 'project_a' as project_a, w ->> 'project_b' as project_b,
  w ->> 'site_a' as site_a, w ->> 'asset_a' as asset_a, w ->> 'asset_b' as asset_b,
  w ->> 'inspection_a' as insp_a, w ->> 'inspection_b' as insp_b,
  w ->> 'tech_a' as tech_a, w ->> 'tech_b' as tech_b
from (select tests.make_world() as w) s \gset

insert into public.assets (organization_id, site_id, kind, name) values
  (:'org_a', :'site_a', 'wind_turbine', 'WTG-02'),
  (:'org_a', :'site_a', 'wind_turbine', 'WTG-03'),
  (:'org_a', :'site_a', 'wind_turbine', 'WTG-04');
select id as wtg2 from public.assets where name = 'WTG-02' and site_id = :'site_a' \gset
select id as wtg3 from public.assets where name = 'WTG-03' and site_id = :'site_a' \gset
select id as wtg4 from public.assets where name = 'WTG-04' and site_id = :'site_a' \gset
insert into public.inspections (project_id, asset_id, kind, blade_length_m) values (:'project_a', :'wtg2', 'wind_blade', 61.2) returning id as insp2 \gset
insert into public.inspections (project_id, asset_id, kind, blade_length_m) values (:'project_a', :'wtg3', 'wind_blade', 61.2) returning id as insp3 \gset
insert into public.inspections (project_id, asset_id, kind, blade_length_m) values (:'project_a', :'wtg4', 'wind_blade', 61.2) returning id as insp4 \gset

-- Proyecto C sin licencia, con una turbina
insert into public.projects (organization_id, name, code) values (:'org_a', 'Proyecto C', 'PC') returning id as project_c \gset
insert into public.project_sites (project_id, site_id) values (:'project_c', :'site_a');
insert into public.project_assignments (project_id, user_id) values (:'project_c', :'tech_a');
insert into public.inspections (project_id, asset_id, kind, blade_length_m) values (:'project_c', :'wtg4', 'wind_blade', 61.2) returning id as insp_c \gset

create function tests.add_cap(p_project uuid, p_insp uuid, p_sha char) returns void language sql as $$
  insert into public.captures (project_id, inspection_id, spectrum, sha256, file_name, original_path, width_px, height_px)
  values (p_project, p_insp, 'rgb', repeat(p_sha, 64), p_sha || '.jpg', 'o/' || p_sha || '.jpg', 5280, 3956);
$$;
grant execute on function tests.add_cap(uuid, uuid, char) to authenticated;

insert into public.licenses (project_id, package, machines_total, max_controllers) values (:'project_a', 'b_integral', 2, 2) returning id as lic_a \gset
insert into public.licenses (project_id, package, machines_total, max_controllers) values (:'project_b', 'a_three_stop', 2, 2) returning id as lic_b \gset

-- Propiedades de la función
select ok((select prosecdef and proconfig = array['search_path=""'] from pg_proc where oid = 'private.license_confirm_from_captures()'::regprocedure),
  'la función es security definer con search_path vacío');
select ok(not has_function_privilege('authenticated', 'private.license_confirm_from_captures()', 'execute')
  and not has_function_privilege('anon', 'private.license_confirm_from_captures()', 'execute'), 'authenticated y anon no ejecutan la función');
select is((select count(*) from pg_trigger where tgrelid = 'public.captures'::regclass and tgname = 'captures_license_confirm'), 1::bigint, 'existe el trigger en captures');

-- 1. Captura nueva de WTG-01: uso confirmado
select tests.login_as(:'tech_a');
select tests.add_cap(:'project_a', :'insp_a', '1');
select tests.logout();
select is((select count(*) from public.license_usages where license_id = :'lic_a' and asset_id = :'asset_a' and state = 'confirmed'
  and overage = false and confirmed_at is not null and reserved_at is null and completed_at is null
  and project_id = :'project_a' and method is null and rc_serial is null and aircraft_serial is null and lease_id is null), 1::bigint,
  'la captura de WTG-01 crea un uso confirmado sin overage');
select tests.login_as(:'tech_a');
select tests.add_cap(:'project_a', :'insp_a', '2');
select tests.logout();
select is((select count(*) from public.license_usages where license_id = :'lic_a'), 1::bigint, 'otra captura de la misma turbina no crea otro uso');
select is((select status from public.licenses where id = :'lic_a'), 'active'::public.license_status, '1 de 2: la licencia sigue active');

-- 2. Uso reserved previo pasa a confirmed y la licencia termina
insert into public.license_usages (license_id, project_id, asset_id, method, state, rc_serial, reserved_at)
  values (:'lic_a', :'project_a', :'wtg2', 'three_stop', 'reserved', 'RC1', now() - interval '1 hour');
select tests.login_as(:'tech_a');
select tests.add_cap(:'project_a', :'insp2', '3');
select tests.logout();
select is((select state from public.license_usages where license_id = :'lic_a' and asset_id = :'wtg2'), 'confirmed'::public.license_usage_state,
  'el uso reserved de WTG-02 pasa a confirmed');
select ok((select confirmed_at is not null and reserved_at is not null and rc_serial = 'RC1' and method = 'three_stop'
  from public.license_usages where license_id = :'lic_a' and asset_id = :'wtg2'), 'conserva reserved_at, método y control');
select is((select count(*) from public.license_usages where license_id = :'lic_a'), 2::bigint, 'no se duplicó el uso de WTG-02');
select is((select status from public.licenses where id = :'lic_a'), 'finished'::public.license_status, '2 de 2: la licencia queda finished');

-- 2b. Uso completed también pasa a confirmed
update public.license_usages set state = 'completed', completed_at = now() where license_id = :'lic_a' and asset_id = :'asset_a';
update public.license_usages set state = 'confirmed' where license_id = :'lic_a' and asset_id = :'wtg2';
select tests.login_as(:'tech_a');
select tests.add_cap(:'project_a', :'insp_a', '4');
select tests.logout();
select is((select state from public.license_usages where license_id = :'lic_a' and asset_id = :'asset_a'), 'confirmed'::public.license_usage_state,
  'un uso completed pasa a confirmed con la captura');

-- 3. Paquete A: no crea usos
select tests.login_as(:'tech_b');
select tests.add_cap(:'project_b', :'insp_b', '5');
select tests.logout();
select is((select count(*) from public.license_usages where license_id = :'lic_b'), 0::bigint, 'a_three_stop: subir fotos no crea usos');
select is((select count(*) from public.captures where inspection_id = :'insp_b' and sha256 = repeat('5', 64)), 1::bigint, 'la captura del paquete A entra');

-- 4. Sin saldo: la captura entra y el uso queda en overage
select tests.login_as(:'tech_a');
select lives_ok(format('select tests.add_cap(%L, %L, ''6'')', :'project_a', :'insp3'), 'sin saldo, el insert de la captura no falla');
select tests.logout();
select is((select count(*) from public.captures where inspection_id = :'insp3'), 1::bigint, 'la captura sin saldo quedó guardada');
select ok((select overage and state = 'confirmed' from public.license_usages where license_id = :'lic_a' and asset_id = :'wtg3'),
  'sin saldo: uso confirmed con overage = true');

-- 5. Lote perdido con permiso libre: se usa y no baja el saldo
delete from public.license_usages where license_id = :'lic_a' and asset_id = :'wtg3';
update public.licenses set machines_total = 4, status = 'active' where id = :'lic_a';
insert into public.license_leases (license_id, rc_serial, install_id, permits, status, issued_at) values
  (:'lic_a', 'RCX', gen_random_uuid(), 1, 'forfeited', now() - interval '3 days') returning id as lease_old \gset
insert into public.license_leases (license_id, rc_serial, install_id, permits, status, issued_at) values
  (:'lic_a', 'RCY', gen_random_uuid(), 1, 'forfeited', now() - interval '2 days') returning id as lease_new \gset
-- el más antiguo ya no tiene sobrante (lo consume WTG-03 reservada para ese lote)
insert into public.license_usages (license_id, project_id, asset_id, state, lease_id, reserved_at)
  select :'lic_a', :'project_a', :'wtg3', 'reserved', :'lease_old', now();
select private.license_available(:'lic_a') as avail0 \gset
select is(:'avail0'::int, 4 - 3 - 1, 'saldo antes: 4 - 3 usos - 1 permiso libre = 0');
select tests.login_as(:'tech_a');
select tests.add_cap(:'project_a', :'insp4', '7');
select tests.logout();
select ok((select lease_id = :'lease_new' and overage = false and state = 'confirmed' from public.license_usages
  where license_id = :'lic_a' and asset_id = :'wtg4'), 'la turbina nueva se ata al lote perdido con sobrante, sin overage');
select is(private.license_available(:'lic_a'), :'avail0'::int, 'el saldo no baja al consumir un permiso perdido');
-- Con el lote perdido ya consumido y sin saldo, la siguiente nueva va a overage (cubierto en 4); el lote antiguo sin sobrante no se toca
select is((select count(*) from public.license_usages where lease_id = :'lease_old'), 1::bigint, 'el lote antiguo sin sobrante no recibió otro uso');

-- 6. Proyecto sin licencia
select tests.login_as(:'tech_a');
select lives_ok(format('select tests.add_cap(%L, %L, ''8'')', :'project_c', :'insp_c'), 'proyecto sin licencia: la captura entra');
select tests.logout();
select is((select count(*) from public.license_usages where project_id = :'project_c'), 0::bigint, 'proyecto sin licencia: no hay usos');

select * from finish();
rollback;
