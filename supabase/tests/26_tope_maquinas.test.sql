begin;
\ir helpers.psql
select plan(39);

select w ->> 'org_a' as org_a, w ->> 'project_a' as project_a,
  w ->> 'admin' as admin, w ->> 'tech_a' as tech_a, w ->> 'mgr_a' as mgr_a
from (select tests.make_world() as w) s \gset

-- Mundo (como postgres): proyecto T del cliente A ligado al parque P del catálogo (dos turbinas).
-- Q (una turbina) y R (una turbina) son parques del catálogo sin ligar; U es un proyecto sin parques.
insert into public.organizations (name, slug) values ('NEXUS', 'nexus-01') returning id as org_cat \gset
insert into public.sites (organization_id, kind, name) values (:'org_cat', 'wind_farm', 'Parque P') returning id as site_p \gset
insert into public.sites (organization_id, kind, name) values (:'org_cat', 'wind_farm', 'Parque Q') returning id as site_q \gset
insert into public.sites (organization_id, kind, name) values (:'org_cat', 'wind_farm', 'Parque R') returning id as site_r \gset
insert into public.assets (organization_id, site_id, kind, name) values (:'org_cat', :'site_p', 'wind_turbine', 'P-01') returning id as asset_p1 \gset
insert into public.assets (organization_id, site_id, kind, name) values (:'org_cat', :'site_p', 'wind_turbine', 'P-02') returning id as asset_p2 \gset
insert into public.assets (organization_id, site_id, kind, name) values (:'org_cat', :'site_q', 'wind_turbine', 'Q-01') returning id as asset_q1 \gset
insert into public.assets (organization_id, site_id, kind, name) values (:'org_cat', :'site_r', 'wind_turbine', 'R-01') returning id as asset_r1 \gset
insert into public.projects (organization_id, name) values (:'org_a', 'Proyecto T') returning id as project_t \gset
insert into public.projects (organization_id, name) values (:'org_a', 'Proyecto U') returning id as project_u \gset
insert into public.project_sites (project_id, site_id) values (:'project_t', :'site_p');

-- 1. El tope: assets de los parques ligados, sin importar la organización dueña del parque
select is(private.project_machine_cap(:'project_t'), 2, 'project_machine_cap: dos turbinas en el parque ligado');
select is(private.project_machine_cap(:'project_u'), 0, 'project_machine_cap: proyecto sin parques, tope 0');

-- 2. Insertar y subir machines_total
select throws_ok(format('insert into public.licenses (project_id, package, machines_total, max_controllers) values (%L, ''b_integral'', 3, 1)', :'project_t'),
  'P0001', 'machines_over_project', 'licencia de 3 con 2 turbinas: rechazada');
select lives_ok(format('insert into public.licenses (project_id, package, machines_total, max_controllers) values (%L, ''b_integral'', 2, 1)', :'project_t'),
  'licencia de 2 con 2 turbinas: aceptada');
delete from public.licenses where project_id = :'project_t';
select lives_ok(format('insert into public.licenses (project_id, package, machines_total, max_controllers) values (%L, ''b_integral'', 1, 1)', :'project_t'),
  'licencia de 1 con 2 turbinas: aceptada');
select id as lic_t from public.licenses where project_id = :'project_t' \gset
select lives_ok(format('update public.licenses set machines_total = 2 where id = %L', :'lic_t'), 'subir a 2: aceptado');
select throws_ok(format('update public.licenses set machines_total = 3 where id = %L', :'lic_t'),
  'P0001', 'machines_over_project', 'subir a 3: rechazado');
select is((select machines_total from public.licenses where id = :'lic_t'), 2, 'la licencia sigue en 2');
select throws_ok(format('insert into public.licenses (project_id, package, machines_total, max_controllers) values (%L, ''a_one_stop'', 1, 1)', :'project_u'),
  'P0001', 'machines_over_project', 'proyecto sin parques: no admite licencia');
-- Pasar la licencia a otro proyecto también se compara contra el tope del destino
select throws_ok(format('update public.licenses set project_id = %L where id = %L', :'project_u', :'lic_t'),
  'P0001', 'machines_over_project', 'mover la licencia a un proyecto sin parques: rechazado');

-- 3. Licencia activa de 2: quitar el parque, borrar o mover una turbina bajan el tope
select throws_ok(format('delete from public.project_sites where project_id = %L and site_id = %L', :'project_t', :'site_p'),
  'P0001', 'machines_under_license', 'activa: desligar el parque, rechazado');
select throws_ok(format('update public.project_sites set site_id = %L where project_id = %L and site_id = %L', :'site_q', :'project_t', :'site_p'),
  'P0001', 'machines_under_license', 'activa: cambiar el parque por uno de una turbina, rechazado');
select throws_ok(format('delete from public.assets where id = %L', :'asset_p2'),
  'P0001', 'machines_under_license', 'activa: borrar una turbina, rechazado');
select throws_ok(format('update public.assets set site_id = %L where id = %L', :'site_q', :'asset_p2'),
  'P0001', 'machines_under_license', 'activa: mover una turbina a un parque no ligado, rechazado');
-- Mover entre dos parques ligados al mismo proyecto no cambia el tope
insert into public.project_sites (project_id, site_id) values (:'project_t', :'site_r');
select lives_ok(format('update public.assets set site_id = %L where id = %L', :'site_r', :'asset_p2'),
  'mover una turbina entre parques ligados: aceptado');
select is(private.project_machine_cap(:'project_t'), 3, 'tope con P y R ligados: 3');
-- Con R (ahora dos turbinas) ligado, quitar P (una turbina) deja 2: alcanza
select lives_ok(format('delete from public.project_sites where project_id = %L and site_id = %L', :'project_t', :'site_p'),
  'quitar un parque que deja el tope igual al total: aceptado');
-- Devolver el mundo: P ligado con P-01 y P-02, R desligado con R-01
insert into public.project_sites (project_id, site_id) values (:'project_t', :'site_p');
update public.assets set site_id = :'site_p' where id = :'asset_p2';
delete from public.project_sites where project_id = :'project_t' and site_id = :'site_r';
select is(private.project_machine_cap(:'project_t'), 2, 'tope de vuelta en 2');

-- 4. Suspendida: bloquea igual
update public.licenses set status = 'suspended' where id = :'lic_t';
select throws_ok(format('delete from public.project_sites where project_id = %L and site_id = %L', :'project_t', :'site_p'),
  'P0001', 'machines_under_license', 'suspendida: desligar el parque, rechazado');
select throws_ok(format('delete from public.assets where id = %L', :'asset_p2'),
  'P0001', 'machines_under_license', 'suspendida: borrar una turbina, rechazado');
select throws_ok(format('update public.assets set site_id = %L where id = %L', :'site_q', :'asset_p2'),
  'P0001', 'machines_under_license', 'suspendida: mover una turbina, rechazado');

-- 5. Terminada: no bloquea
update public.licenses set status = 'finished' where id = :'lic_t';
select lives_ok(format('update public.assets set site_id = %L where id = %L', :'site_q', :'asset_p2'),
  'terminada: mover una turbina, aceptado');
select lives_ok(format('delete from public.assets where id = %L', :'asset_p1'),
  'terminada: borrar una turbina, aceptado');
select lives_ok(format('delete from public.project_sites where project_id = %L and site_id = %L', :'project_t', :'site_p'),
  'terminada: desligar el parque, aceptado');
select is(private.project_machine_cap(:'project_t'), 0, 'tope sin parques: 0');
-- Reactivarla por encima del tope vuelve a ser contratar más máquinas de las que hay
select throws_ok(format('update public.licenses set status = ''active'' where id = %L', :'lic_t'),
  'P0001', 'machines_over_project', 'reactivar una licencia por encima del tope: rechazado');

select throws_ok(format('update public.licenses set status = ''suspended'' where id = %L', :'lic_t'),
  'P0001', 'machines_over_project', 'pasarla de terminada a suspendida por encima del tope: rechazado');

-- 6. Bajar el total siempre se permite, aunque la licencia ya estuviera por encima del tope
-- (datos de antes de esta regla: se simula saltando los triggers)
set local session_replication_role = replica;
update public.licenses set status = 'suspended' where id = :'lic_t';
set local session_replication_role = origin;
select is((select status::text from public.licenses where id = :'lic_t'), 'suspended', 'licencia vieja por encima del tope, suspendida');
select lives_ok(format('update public.licenses set machines_total = 1 where id = %L', :'lic_t'),
  'bajar el total de una licencia ya por encima del tope: aceptado');

-- 7. Borrar el proyecto completo no se bloquea (cascade de project_sites y licencias)
insert into public.projects (organization_id, name) values (:'org_a', 'Proyecto V') returning id as project_v \gset
insert into public.project_sites (project_id, site_id) values (:'project_v', :'site_r');
insert into public.licenses (project_id, package, machines_total, max_controllers) values (:'project_v', 'b_integral', 1, 1);
select lives_ok(format('delete from public.projects where id = %L', :'project_v'), 'delete from projects con licencia activa: aceptado');
select is((select count(*)::int from public.project_sites where project_id = :'project_v'), 0, 'project_sites borrados en cascada');
select is((select count(*)::int from public.licenses where project_id = :'project_v'), 0, 'licencia borrada en cascada');

insert into public.projects (organization_id, name) values (:'org_a', 'Proyecto W') returning id as project_w \gset
insert into public.project_sites (project_id, site_id) values (:'project_w', :'site_r');
insert into public.licenses (project_id, package, machines_total, max_controllers) values (:'project_w', 'b_integral', 1, 1);
select tests.login_as(:'admin');
select is(public.delete_project_row(:'project_w') ->> 'status', 'deleted', 'delete_project_row con licencia activa: borrado');
select tests.logout();
select is((select count(*)::int from public.projects where id = :'project_w'), 0, 'proyecto W borrado');

-- 8. RPC del web: solo admin
select tests.login_as(:'admin');
select is(public.project_machine_cap(:'project_a'), 1, 'admin: project_machine_cap del proyecto A');
select tests.logout();
select tests.login_as(:'mgr_a');
select throws_ok(format('select public.project_machine_cap(%L)', :'project_a'), '42501', 'not_allowed', 'gerente: rechazado');
select tests.logout();
select tests.login_as(:'tech_a');
select throws_ok(format('select public.project_machine_cap(%L)', :'project_a'), '42501', 'not_allowed', 'técnico: rechazado');
select throws_ok(format('select private.project_machine_cap(%L)', :'project_a'), '42501', null, 'private.project_machine_cap no se concede a authenticated');
select tests.logout();
select tests.login_anon();
select throws_ok(format('select public.project_machine_cap(%L)', :'project_a'), '42501', null, 'anónimo: sin permiso');
select tests.logout();

select * from finish();
rollback;
