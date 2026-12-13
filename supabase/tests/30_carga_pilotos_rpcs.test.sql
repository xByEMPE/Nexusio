begin;
\ir helpers.psql
select plan(41);

select w ->> 'org_a' as org_a, w ->> 'site_a' as site_a, w ->> 'project_a' as project_a, w ->> 'project_b' as project_b,
  w ->> 'asset_a' as asset_a, w ->> 'asset_b' as asset_b, w ->> 'inspection_a' as inspection_a, w ->> 'inspection_b' as inspection_b,
  w ->> 'admin' as admin, w ->> 'tech_a' as tech_a, w ->> 'tech_b' as tech_b
from (select tests.make_world() as w) s \gset

select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
select tests.create_user('pilot_free@w.test') as pilot_free \gset
select tests.add_member(:'org_a', :'pilot_free', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a');
insert into public.licenses (project_id, package, machines_total, max_controllers, status)
values (:'project_a', 'b_integral', 1, 2, 'active');
insert into public.assets (organization_id, site_id, kind, name) values (:'org_a', :'site_a', 'wind_turbine', 'WTG-02');
select id as asset_2 from public.assets where name = 'WTG-02' and site_id = :'site_a' \gset

-- ---- desktop_projects ------------------------------------------------------------------------------------------
select tests.login_as(:'pilot_a');
select is((select jsonb_array_length(public.desktop_projects())), 1, 'pilot_a ve un proyecto');
select is(public.desktop_projects() -> 0 ->> 'id', :'project_a', 'es project_a');
select is(public.desktop_projects() -> 0 ->> 'client_name', 'Org A', 'client_name = nombre de la organización');
select tests.login_as(:'pilot_free');
select is(public.desktop_projects(), '[]'::jsonb, 'piloto no asignado ve []');
select tests.login_as(:'tech_b');
select is((select count(*) from jsonb_array_elements(public.desktop_projects()) e where e ->> 'id' = :'project_a'), 0::bigint,
  'tech_b no ve project_a');
select tests.logout();
update public.licenses set status = 'suspended' where project_id = :'project_a';
select tests.login_as(:'pilot_a');
select is(public.desktop_projects(), '[]'::jsonb, 'piloto con licencia suspendida ve []');
select tests.logout();
update public.licenses set status = 'active' where project_id = :'project_a';

-- ---- desktop_project_turbines ----------------------------------------------------------------------------------
select tests.login_as(:'pilot_a');
select is((select jsonb_array_length(public.desktop_project_turbines(:'project_a'))), 2, 'devuelve 2 turbinas');
select is(public.desktop_project_turbines(:'project_a') -> 0 -> 'required_blades', '["A","B","C"]'::jsonb, 'required_blades A,B,C');
select is(public.desktop_project_turbines(:'project_a') -> 0 ->> 'name', 'WTG-01', 'ordenadas por nombre');
select is(public.desktop_project_turbines(:'project_a') -> 0 ->> 'site_name', 'Parque A', 'site_name');
select is(public.desktop_project_turbines(:'project_a') -> 1 -> 'inspection', 'null'::jsonb, 'WTG-02 sin inspección: null');
select is(public.desktop_project_turbines(:'project_a') -> 0 #>> '{inspection,id}', :'inspection_a', 'WTG-01 trae su inspección');
select throws_ok(format('select public.desktop_project_turbines(%L)', :'project_b'), '42501', 'not_allowed', 'pilot_a en project_b: 42501');

-- ---- desktop_open_inspection -----------------------------------------------------------------------------------
select gen_random_uuid() as new_insp \gset
select is(public.desktop_open_inspection(:'project_a', :'asset_2', :'new_insp'),
  jsonb_build_object('id', :'new_insp'::uuid, 'status', 'captured', 'created', true), 'crea la inspección de WTG-02 con el id dado');
select is(public.desktop_open_inspection(:'project_a', :'asset_2') ->> 'id', :'new_insp', 'segunda llamada: mismo id');
select is(public.desktop_open_inspection(:'project_a', :'asset_2', gen_random_uuid()) ->> 'created', 'false', 'segunda llamada: created = false');
select throws_ok(format('select public.desktop_open_inspection(%L, %L)', :'project_a', :'asset_b'), '22023', 'asset_not_in_project',
  'activo de otro proyecto: 22023');
select tests.logout();

update public.inspections set status = 'approved' where id = :'new_insp';
select tests.login_as(:'pilot_a');
select throws_ok(format('select public.desktop_open_inspection(%L, %L)', :'project_a', :'asset_2'), 'P0001', 'inspection_locked',
  'aprobada: inspection_locked');
select tests.logout();
update public.inspections set status = 'captured', deleting_at = now() where id = :'new_insp';
select tests.login_as(:'pilot_a');
select throws_ok(format('select public.desktop_open_inspection(%L, %L)', :'project_a', :'asset_2'), 'P0001', 'inspection_deleting',
  'en eliminación: inspection_deleting');
select is((select count(*) from jsonb_array_elements(public.desktop_project_turbines(:'project_a')) e where e ->> 'name' = 'WTG-02'),
  0::bigint, 'turbina con inspección en eliminación se omite');
select tests.logout();
update public.inspections set deleting_at = null where id = :'new_insp';

-- ---- desktop_save_position -------------------------------------------------------------------------------------
select tests.login_as(:'pilot_a');
select lives_ok(format('select public.desktop_save_position(%L, 10.5, -70.25, %L)', :'new_insp', 'gps'), 'guarda posición');
select tests.logout();
select is((select asset_lat::text || ',' || asset_lon::text || ',' || asset_position_source from public.inspections where id = :'new_insp'),
  '10.5,-70.25,gps', 'la posición quedó escrita');
select tests.login_as(:'pilot_a');
select throws_ok(format('select public.desktop_save_position(%L, 10, 10, %L)', :'new_insp', 'x'), '22023', 'invalid_position', 'source x: 22023');
select throws_ok(format('select public.desktop_save_position(%L, 91, 10, %L)', :'new_insp', 'gps'), '22023', 'invalid_position', 'lat fuera de rango: 22023');
-- Inspección de otro proyecto (project_b): el piloto de project_a no escribe ni cierra
select throws_ok(format('select public.desktop_save_position(%L, 10, 10, %L)', :'inspection_b', 'gps'), '42501', 'not_allowed',
  'guardar posición en inspección de otro proyecto: 42501');
select throws_ok(format('select public.desktop_close_inspection(%L)', :'inspection_b'), '42501', 'not_allowed',
  'cerrar inspección de otro proyecto: 42501');

-- ---- desktop_close_inspection ----------------------------------------------------------------------------------
select throws_ok(format('select public.desktop_close_inspection(%L)', :'new_insp'), 'P0001', 'inspection_incomplete',
  'sin capturas: inspection_incomplete');
select tests.logout();
-- detail con los faltantes
select set_config('t.insp', :'new_insp', true);
do $$ declare v_detail text; begin
  declare v_insp uuid := current_setting('t.insp')::uuid;
  begin
    perform tests.login_as((select id from auth.users where email = 'pilot_a@w.test'));
    perform public.desktop_close_inspection(v_insp);
  exception when others then get stacked diagnostics v_detail = pg_exception_detail;
  end;
  perform tests.logout();
  perform set_config('t.detail', v_detail, true);
end $$;
select ok(current_setting('t.detail') like '%"A-LE"%' and current_setting('t.detail') like '%"C-SS"%', 'detail lista A-LE ... C-SS');

insert into public.captures (project_id, inspection_id, spectrum, sha256, file_name, original_path, width_px, height_px)
select :'project_a', :'new_insp', 'rgb', repeat(md5(b || f), 2), b || f || '.jpg', 'o/' || b || f, 100, 100
from unnest(array['A','B','C']) b, unnest(array['LE','TE','PS','SS']) f;
insert into public.blade_captures (capture_id, project_id, blade, face)
select c.id, :'project_a', substr(c.file_name, 1, 1)::public.blade_position, substr(c.file_name, 2, 2)::public.blade_face
from public.captures c where c.inspection_id = :'new_insp';
-- Con requeridas {A} y solo 4 de A: cierra
delete from public.blade_captures where capture_id in (select id from public.captures where inspection_id = :'new_insp' and file_name not like 'A%');
select tests.login_as(:'tech_a');
select lives_ok(format('select public.set_turbine_required_blades(%L, %L, %L)', :'project_a', :'asset_2', '{A}'), 'requeridas {A}');
select tests.logout();
select tests.login_as(:'pilot_a');
select lives_ok(format('select public.desktop_close_inspection(%L)', :'new_insp'), 'cierra con {A} y las 4 de A');
select isnt((select public.desktop_close_inspection(:'new_insp') ->> 'closed_at'), null, 'segunda llamada devuelve closed_at');
select is((select (e -> 'inspection' ->> 'closed_at') is not null from jsonb_array_elements(public.desktop_project_turbines(:'project_a')) e
  where e ->> 'name' = 'WTG-02'), true, 'inspection.closed_at no es null tras cerrar');
select throws_ok(format('select public.desktop_open_inspection(%L, %L)', :'project_a', :'asset_2'), 'P0001', 'inspection_closed', 'cerrada: inspection_closed');
select throws_ok(format('select public.desktop_save_position(%L, 1, 1, %L)', :'new_insp', 'gps'), 'P0001', 'inspection_closed', 'guardar posición en cerrada: inspection_closed');
select tests.logout();

-- ---- reopen_inspection_upload ----------------------------------------------------------------------------------
select tests.login_as(:'pilot_a');
select throws_ok(format('select public.reopen_inspection_upload(%L)', :'new_insp'), '42501', 'not_allowed', 'piloto no reabre: 42501');
select tests.login_as(:'tech_a');
select lives_ok(format('select public.reopen_inspection_upload(%L)', :'new_insp'), 'técnico reabre');
select tests.logout();
select is((select upload_closed_at is null and upload_closed_by is null and status = 'captured' from public.inspections where id = :'new_insp'),
  true, 'reabierta: columnas null y status intacto');
select ok(coalesce(current_setting('nexus.upload_closure', true), '') <> 'on', 'la ventana del guard quedó restaurada');
-- Con las 12 capturas (A, B y C x 4 caras) y las tres palas requeridas, cierra
insert into public.blade_captures (capture_id, project_id, blade, face)
select c.id, :'project_a', substr(c.file_name, 1, 1)::public.blade_position, substr(c.file_name, 2, 2)::public.blade_face
from public.captures c where c.inspection_id = :'new_insp' and c.file_name not like 'A%';
delete from public.project_turbine_blades;
select tests.login_as(:'pilot_a');
select lives_ok(format('select public.desktop_close_inspection(%L)', :'new_insp'), 'cierra con las 12 capturas');
select tests.logout();
select is((select upload_closed_at is not null from public.inspections where id = :'new_insp'), true, 'quedó cerrada');
update public.projects set status = 'archived' where id = :'project_a';
select tests.login_as(:'pilot_a');
select is(public.desktop_projects(), '[]'::jsonb, 'proyecto archivado no aparece');
select tests.logout();

select * from finish();
rollback;
