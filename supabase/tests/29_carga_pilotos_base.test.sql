begin;
\ir helpers.psql
select plan(41);

select w ->> 'org_a' as org_a, w ->> 'site_a' as site_a, w ->> 'project_a' as project_a, w ->> 'asset_a' as asset_a, w ->> 'asset_b' as asset_b,
  w ->> 'inspection_a' as inspection_a, w ->> 'admin' as admin, w ->> 'tech_a' as tech_a
from (select tests.make_world() as w) s \gset

-- Piloto asignado, Gerente que vuela asignado, Gerente que no vuela asignado, piloto no asignado
select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
select tests.create_user('flyer_a@w.test') as flyer_a \gset
select tests.add_member(:'org_a', :'flyer_a', 'client_manager');
update public.organization_members set flies = true where user_id = :'flyer_a';
select tests.create_user('mgr_nofly_a@w.test') as mgr_nofly_a \gset
select tests.add_member(:'org_a', :'mgr_nofly_a', 'client_manager');
update public.organization_members set flies = true where user_id = :'mgr_nofly_a';
select tests.create_user('pilot_free@w.test') as pilot_free \gset
select tests.add_member(:'org_a', :'pilot_free', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values
  (:'project_a', :'pilot_a'), (:'project_a', :'flyer_a'), (:'project_a', :'mgr_nofly_a');
-- Pierde la marca flies: su asignación se borra sola (drop_member_assignments)
update public.organization_members set flies = false where user_id = :'mgr_nofly_a';

-- ---- can_pilot_upload ------------------------------------------------------------------------------------------
-- Sin licencia
select tests.login_as(:'pilot_a');
select is(private.can_pilot_upload(:'project_a'), false, 'piloto sin licencia: no');
select tests.logout();

insert into public.licenses (project_id, package, machines_total, max_controllers, status)
values (:'project_a', 'b_integral', 1, 2, 'active');

select tests.login_as(:'pilot_a');
select is(private.can_pilot_upload(:'project_a'), true, 'piloto, licencia B active: sí');
select tests.login_as(:'flyer_a');
select is(private.can_pilot_upload(:'project_a'), true, 'Gerente que vuela, licencia B active: sí');
select tests.login_as(:'mgr_nofly_a');
select is(private.can_pilot_upload(:'project_a'), false, 'Gerente que ya no vuela (flies = false): no');
select tests.login_as(:'pilot_free');
select is(private.can_pilot_upload(:'project_a'), false, 'piloto no asignado: no');
select tests.logout();

update public.licenses set status = 'finished' where project_id = :'project_a';
select tests.login_as(:'pilot_a');
select is(private.can_pilot_upload(:'project_a'), true, 'piloto, licencia B finished: sí');
select tests.login_as(:'flyer_a');
select is(private.can_pilot_upload(:'project_a'), true, 'Gerente que vuela, licencia B finished: sí');
select tests.logout();

update public.licenses set status = 'suspended' where project_id = :'project_a';
select tests.login_as(:'pilot_a');
select is(private.can_pilot_upload(:'project_a'), false, 'piloto, licencia suspended: no');
select tests.logout();

update public.licenses set status = 'active', package = 'a_one_stop' where project_id = :'project_a';
select tests.login_as(:'pilot_a');
select is(private.can_pilot_upload(:'project_a'), false, 'piloto, licencia a_one_stop: no');
select tests.logout();
update public.licenses set package = 'b_integral' where project_id = :'project_a';

-- ---- can_upload_project ----------------------------------------------------------------------------------------
delete from public.licenses where project_id = :'project_a';
select tests.login_as(:'tech_a');
select is(private.can_upload_project(:'project_a'), true, 'técnico asignado sin licencia: sí');
select tests.login_as(:'admin');
select is(private.can_upload_project(:'project_a'), true, 'admin sin licencia: sí');
select tests.login_as(:'pilot_a');
select is(private.can_upload_project(:'project_a'), false, 'piloto sin licencia: no');
select tests.logout();

-- ---- Guard del cierre ------------------------------------------------------------------------------------------
select tests.login_as(:'tech_a');
select throws_ok(format('update public.inspections set upload_closed_at = now() where id = %L', :'inspection_a'),
  'P0001', 'upload_closure_protected', 'update directo de upload_closed_at por técnico: P0001');
select tests.logout();
select lives_ok($$select set_config('nexus.upload_closure', 'on', true)$$, 'abre la ventana del guard');
select tests.login_as(:'tech_a');
select lives_ok(format('update public.inspections set upload_closed_at = now() where id = %L', :'inspection_a'),
  'con nexus.upload_closure = on el update funciona');
select tests.logout();
select is(private.inspection_upload_closed(:'inspection_a'), true, 'inspection_upload_closed: true');
select lives_ok($$select set_config('nexus.upload_closure', 'off', true)$$, 'cierra la ventana del guard');
select tests.login_as(:'tech_a');
select throws_ok(format('update public.inspections set upload_closed_at = null where id = %L', :'inspection_a'),
  'P0001', 'upload_closure_protected', 'reabrir directo: P0001');
select tests.logout();

-- INSERT: el personal no crea una inspección ya cerrada
insert into public.assets (organization_id, site_id, kind, name) values (:'org_a', :'site_a', 'wind_turbine', 'WTG-02');
select tests.login_as(:'tech_a');
select throws_ok(format($$insert into public.inspections (project_id, asset_id, kind, blade_length_m, upload_closed_at)
  select %L, id, 'wind_blade', 61, now() from public.assets where name = 'WTG-02'$$, :'project_a'),
  'P0001', 'upload_closure_protected', 'insert con upload_closed_at por técnico: P0001');
select tests.logout();

-- ---- Palas requeridas ------------------------------------------------------------------------------------------
select is(private.required_blades(:'project_a', :'asset_a'), '{A,B,C}'::public.blade_position[], 'sin fila: {A,B,C}');
select tests.login_as(:'tech_a');
select lives_ok(format('select public.set_turbine_required_blades(%L, %L, %L)', :'project_a', :'asset_a', '{A,B}'),
  'técnico guarda {A,B}');
select is(private.required_blades(:'project_a', :'asset_a'), '{A,B}'::public.blade_position[], 'required_blades devuelve {A,B}');
select is((select count(*) from public.project_turbine_blades), 1::bigint, 'técnico ve la fila de project_turbine_blades');
select lives_ok(format('select public.set_turbine_required_blades(%L, %L, %L)', :'project_a', :'asset_a', '{A,B,C}'),
  'técnico guarda {A,B,C}');
select tests.logout();
select is((select count(*) from public.project_turbine_blades), 0::bigint, '{A,B,C} borra la fila');
select tests.login_as(:'tech_a');
select throws_ok(format('select public.set_turbine_required_blades(%L, %L, %L)', :'project_a', :'asset_a', '{}'),
  '22023', 'invalid_blades', '{} da invalid_blades');
select throws_ok(format('select public.set_turbine_required_blades(%L, %L, %L)', :'project_a', :'asset_a', '{A,A}'),
  '22023', 'invalid_blades', '{A,A} da invalid_blades');
select throws_ok(format('select public.set_turbine_required_blades(%L, %L, %L)', :'project_a', :'asset_b', '{A}'),
  '22023', 'asset_not_in_project', 'activo de otro proyecto: asset_not_in_project');
select lives_ok(format('select public.set_turbine_required_blades(%L, %L, %L)', :'project_a', :'asset_a', '{C}'), 'técnico guarda {C}');
select tests.login_as(:'pilot_a');
select throws_ok(format('select public.set_turbine_required_blades(%L, %L, %L)', :'project_a', :'asset_a', '{A}'),
  '42501', 'not_allowed', 'piloto: not_allowed');
select is((select count(*) from public.project_turbine_blades), 0::bigint, 'piloto no ve filas de project_turbine_blades');
select tests.logout();

-- ---- Borrar al usuario que cerró (FK on delete set null) -------------------------------------------------------
select tests.create_user('closer@w.test') as closer \gset
select lives_ok(format($$select set_config('nexus.upload_closure', 'on', true);
  update public.inspections set upload_closed_by = %L where id = %L;
  select set_config('nexus.upload_closure', 'off', true)$$, :'closer', :'inspection_a'), 'cierre atribuido al usuario');
select upload_closed_at as closed_before from public.inspections where id = :'inspection_a' \gset
delete from auth.users where id = :'closer';
select is((select upload_closed_by from public.inspections where id = :'inspection_a'), null::uuid,
  'borrar al usuario deja upload_closed_by nulo');
select is((select upload_closed_at from public.inspections where id = :'inspection_a'), :'closed_before'::timestamptz,
  'upload_closed_at no cambia');
select tests.login_as(:'tech_a');
select throws_ok(format('update public.inspections set upload_closed_at = null where id = %L', :'inspection_a'),
  'P0001', 'upload_closure_protected', 'poner upload_closed_at en null directo sigue rechazado');
select tests.logout();

-- ---- Backfill del cierre (private.backfill_upload_closure, la llama la migración) ----------------------------
-- Inspecciones nuevas, abiertas: vacía pending («Nueva inspección»), vacía captured, pending con capturas,
-- approved sin capturas, processing sin capturas
insert into public.assets (organization_id, site_id, kind, name) values
  (:'org_a', :'site_a', 'wind_turbine', 'BF-01'), (:'org_a', :'site_a', 'wind_turbine', 'BF-02'),
  (:'org_a', :'site_a', 'wind_turbine', 'BF-03'), (:'org_a', :'site_a', 'wind_turbine', 'BF-04'),
  (:'org_a', :'site_a', 'wind_turbine', 'BF-05');
insert into public.inspections (project_id, asset_id, kind, blade_length_m, status)
select :'project_a', a.id, 'wind_blade', 61, v.status::public.inspection_status
from public.assets a join (values ('BF-01', 'pending'), ('BF-02', 'captured'), ('BF-03', 'pending'),
  ('BF-04', 'approved'), ('BF-05', 'processing')) v (name, status) on v.name = a.name;
insert into public.captures (project_id, inspection_id, spectrum, sha256, file_name, original_path, width_px, height_px)
select :'project_a', i.id, 'rgb', repeat('f', 64), 'bf.jpg', 'o/bf.jpg', 5280, 3956
from public.inspections i join public.assets a on a.id = i.asset_id where a.name = 'BF-03';

select tests.login_as(:'tech_a');
select throws_ok('select private.backfill_upload_closure()', '42501', null, 'el personal no puede ejecutar el backfill');
select tests.logout();
select private.backfill_upload_closure();

select is((select i.upload_closed_at is null from public.inspections i join public.assets a on a.id = i.asset_id
  where a.name = 'BF-01'), true, 'backfill: pending vacía («Nueva inspección») sigue abierta');
select is((select i.upload_closed_at is null from public.inspections i join public.assets a on a.id = i.asset_id
  where a.name = 'BF-02'), true, 'backfill: captured vacía sigue abierta');
select is((select i.upload_closed_at is not null from public.inspections i join public.assets a on a.id = i.asset_id
  where a.name = 'BF-03'), true, 'backfill: con capturas queda cerrada');
select is((select i.upload_closed_at is not null from public.inspections i join public.assets a on a.id = i.asset_id
  where a.name = 'BF-04'), true, 'backfill: approved sin capturas queda cerrada');
select is((select i.upload_closed_at is not null from public.inspections i join public.assets a on a.id = i.asset_id
  where a.name = 'BF-05'), true, 'backfill: processing sin capturas queda cerrada');

select * from finish();
rollback;
