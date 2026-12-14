begin;
\ir helpers.psql
select plan(78);

select w ->> 'org_a' as org_a, w ->> 'project_a' as project_a, w ->> 'project_b' as project_b,
  w ->> 'inspection_a' as insp_a, w ->> 'inspection_b' as insp_b, w ->> 'capture_a' as cap_a,
  w ->> 'admin' as admin, w ->> 'tech_a' as tech_a, w ->> 'tech_b' as tech_b, w ->> 'service_a' as service_a,
  w ->> 'mgr_a' as mgr_a, w ->> 'viewer_a' as viewer_a, w ->> 'mgr_b' as mgr_b
from (select tests.make_world() as w) s \gset

-- Datos (como postgres): piloto del cliente asignado a A, inspección aprobada, otra en revisión y otra en borrado
select tests.create_user('pilot_a@w.test') as pilot_a \gset
select tests.add_member(:'org_a', :'pilot_a', 'client_pilot');
insert into public.project_assignments (project_id, user_id) values (:'project_a', :'pilot_a');

update public.inspections set status = 'approved' where id in (:'insp_a', :'insp_b');
insert into public.assets (organization_id, site_id, kind, name)
  select organization_id, site_id, kind, 'WTG-02' from public.assets where id = (select asset_id from public.inspections where id = :'insp_a') returning id as asset_2 \gset
insert into public.assets (organization_id, site_id, kind, name)
  select organization_id, site_id, kind, 'WTG-03' from public.assets where id = (select asset_id from public.inspections where id = :'insp_a') returning id as asset_3 \gset
insert into public.inspections (project_id, asset_id, kind, status) values (:'project_a', :'asset_2', 'wind_blade', 'in_review') returning id as insp_review \gset
insert into public.inspections (project_id, asset_id, kind, status) values (:'project_a', :'asset_3', 'wind_blade', 'approved') returning id as insp_deleting \gset
update public.inspections set deleting_at = now() where id = :'insp_deleting';

select id as t_crack from public.finding_types where code = 'crack' \gset
insert into public.findings (project_id, inspection_id, capture_id, type_id, severity, region, status)
  values (:'project_a', :'insp_a', :'cap_a', :'t_crack', 3, '{"type":"box","points":[[0.1,0.1],[0.2,0.2]]}', 'confirmed')
  returning id as f_a \gset
insert into public.findings (project_id, inspection_id, capture_id, type_id, severity, region, status)
  values (:'project_a', :'insp_a', :'cap_a', :'t_crack', 2, '{"type":"box","points":[[0.3,0.3],[0.4,0.4]]}', 'detected')
  returning id as f_a2 \gset
insert into public.findings (project_id, inspection_id, capture_id, type_id, severity, region, status)
  values (:'project_a', :'insp_a', :'cap_a', :'t_crack', 1, '{"type":"box","points":[[0.5,0.5],[0.6,0.6]]}', 'confirmed')
  returning id as f_a3 \gset
insert into public.finding_translations (finding_id, language, source_hash, text, origin)
  values (:'f_a', 'en', repeat('c', 64), 'Crack on the leading edge', 'dictionary');

insert into public.inspection_reports (inspection_id, project_id, language, format, data_hash, storage_path, report_code, size_bytes, generated_at)
  values (:'insp_a', :'project_a', 'es', 'pdf', repeat('d', 64), 'x/y.pdf', 'PA-WTG-01', 1000, now()) returning id as rep_a \gset
insert into public.report_downloads (report_id, inspection_id, project_id, user_id, language, format, data_hash)
  values (:'rep_a', :'insp_a', :'project_a', :'mgr_a', 'es', 'pdf', repeat('d', 64));
-- Lo mismo en el proyecto B (para comprobar que el técnico solo ve sus proyectos y el admin todo)
insert into public.inspection_reports (inspection_id, project_id, language, format, data_hash, storage_path, report_code, size_bytes, generated_at)
  values (:'insp_b', :'project_b', 'en', 'xlsx', repeat('e', 64), 'x/z.xlsx', 'PB-WTG-01', 2000, now()) returning id as rep_b \gset
insert into public.report_downloads (report_id, inspection_id, project_id, user_id, language, format, data_hash)
  values (:'rep_b', :'insp_b', :'project_b', :'mgr_b', 'en', 'xlsx', repeat('e', 64));

-- Lector del cliente A sin registrar en el proyecto
select tests.create_user('viewer_a2@w.test') as viewer_a2 \gset
select tests.add_member(:'org_a', :'viewer_a2', 'client_viewer');

-- ---- report_access ------------------------------------------------------------------------------------------------
select tests.login_as(:'admin');
select is(public.report_access(:'insp_a'), true, 'admin: inspección aprobada');
select is(public.report_access(:'insp_review'), false, 'admin: inspección en revisión no');
select is(public.report_access(gen_random_uuid()), false, 'admin: inspección inexistente no');
select is(public.report_access(:'insp_deleting'), false, 'admin: inspección en borrado no (ni el admin)');
select tests.logout();

select tests.login_as(:'tech_a');
select is(public.report_access(:'insp_a'), true, 'técnico asignado: inspección aprobada');
select is(public.report_access(:'insp_review'), false, 'técnico asignado: inspección en revisión no');
select is(public.report_access(:'insp_deleting'), false, 'técnico asignado: inspección en borrado no');
select tests.logout();

select tests.login_as(:'tech_b');
select is(public.report_access(:'insp_a'), false, 'técnico no asignado al proyecto no');
select tests.logout();

select tests.login_as(:'service_a');
select is(public.report_access(:'insp_a'), false, 'servicio asignado (no personal NEXUS ni cliente) no');
select tests.logout();

select tests.login_as(:'mgr_a');
select is(public.report_access(:'insp_a'), true, 'client_manager: inspección aprobada');
select is(public.report_access(:'insp_review'), false, 'client_manager: inspección en revisión no');
select is(public.report_access(:'insp_deleting'), false, 'client_manager: inspección en borrado no');
select tests.logout();

select tests.login_as(:'viewer_a');
select is(public.report_access(:'insp_a'), true, 'client_viewer registrado: inspección aprobada');
select tests.logout();

select tests.login_as(:'viewer_a2');
select is(public.report_access(:'insp_a'), false, 'client_viewer no registrado en el proyecto no');
select tests.logout();

select tests.login_as(:'pilot_a');
select is(public.report_access(:'insp_a'), false, 'client_pilot no');
select tests.logout();

select tests.login_as(:'mgr_b');
select is(public.report_access(:'insp_a'), false, 'usuario de otra organización no');
select is(public.report_access(:'insp_b'), true, 'mgr_b: su propia inspección aprobada');
select tests.logout();

-- Cliente «solo apps»: su Gerente no descarga
update public.organizations set service_mode = 'app_only' where id = (select organization_id from public.projects where id = :'project_b');
select tests.login_as(:'mgr_b');
select is(public.report_access(:'insp_b'), false, 'client_manager de un cliente app_only no');
select tests.logout();
update public.organizations set service_mode = 'full_platform' where id = (select organization_id from public.projects where id = :'project_b');

select tests.login_anon();
select throws_ok(format('select public.report_access(%L)', :'insp_a'), '42501', null, 'anon no ejecuta report_access');
select tests.logout();

-- ---- inspection_reports / report_downloads: solo el personal lee; nadie escribe por API ----------------------------
select tests.login_as(:'mgr_a');
select is((select count(*) from public.inspection_reports), 0::bigint, 'cliente no ve inspection_reports');
select is((select count(*) from public.report_downloads), 0::bigint, 'cliente no ve report_downloads');
select throws_ok(format('insert into public.report_downloads (inspection_id, project_id, user_id, language, format) values (%L, %L, %L, ''es'', ''pdf'')',
  :'insp_a', :'project_a', :'mgr_a'), '42501', null, 'cliente no inserta en report_downloads');
select throws_ok(format('insert into public.inspection_reports (inspection_id, project_id, language, format) values (%L, %L, ''en'', ''pdf'')',
  :'insp_a', :'project_a'), '42501', null, 'cliente no inserta en inspection_reports');
select throws_ok('select * from public.report_settings', '42501', null, 'cliente no lee report_settings');
select is((select count(*) from public.finding_translations), 0::bigint, 'cliente no ve finding_translations');
select tests.logout();

select tests.login_as(:'admin');
select is((select count(*) from public.inspection_reports), 2::bigint, 'admin ve todos los inspection_reports');
select is((select count(*) from public.report_downloads), 2::bigint, 'admin ve todo el registro de descargas');
select throws_ok(format('insert into public.report_downloads (inspection_id, project_id, user_id, language, format) values (%L, %L, %L, ''es'', ''pdf'')',
  :'insp_a', :'project_a', :'admin'), '42501', null, 'ni el admin inserta en report_downloads');
select throws_ok(format('update public.inspection_reports set size_bytes = 1 where id = %L', :'rep_a'), '42501', null,
  'ni el admin actualiza inspection_reports');
select is((select count(*) from public.finding_translations), 1::bigint, 'admin ve finding_translations');
select throws_ok(format('delete from public.finding_translations where finding_id = %L', :'f_a'), '42501', null,
  'ni el admin borra traducciones');
select tests.logout();

select tests.login_as(:'tech_a');
select is((select count(*) from public.inspection_reports), 1::bigint, 'técnico asignado: solo los reportes de su proyecto');
select is((select count(*) from public.report_downloads), 1::bigint, 'técnico asignado: solo las descargas de su proyecto');
select is((select count(*) from public.finding_translations), 1::bigint, 'técnico asignado ve la traducción');
select is(tests.affected(format('update public.finding_translations set text = ''Crack'', origin = ''manual'' where finding_id = %L', :'f_a')),
  1::bigint, 'técnico asignado corrige una traducción');
select lives_ok(format('insert into public.finding_translations (finding_id, language, source_hash, text, origin) values (%L, ''en'', ''h'', ''Erosion'', ''manual'')', :'f_a2'),
  'técnico asignado inserta una traducción');
select tests.logout();

select tests.login_as(:'tech_b');
select is((select count(*) from public.inspection_reports where project_id = :'project_a'), 0::bigint, 'técnico no asignado: 0 reportes del proyecto A');
select is((select count(*) from public.report_downloads where project_id = :'project_a'), 0::bigint, 'técnico no asignado: 0 descargas del proyecto A');
select is((select count(*) from public.finding_translations), 0::bigint, 'técnico no asignado: 0 traducciones');
select is(tests.affected(format('update public.finding_translations set text = ''x'' where finding_id = %L', :'f_a')), 0::bigint,
  'técnico no asignado no corrige traducciones');
select throws_ok(format('insert into public.finding_translations (finding_id, language, source_hash, text, origin) values (%L, ''en'', ''h'', ''x'', ''manual'')', :'f_a3'),
  '42501', null, 'técnico no asignado no inserta traducciones');
select tests.logout();

-- ---- translation_glossary --------------------------------------------------------------------------------------------
select ok((select count(*) >= 20 from public.translation_glossary where kind = 'term'), 'semilla: al menos 20 términos');
select is((select target_en from public.translation_glossary where kind = 'phrase' and source_es = 'Perdida de guardapolvo'),
  'Dust boot missing', 'semilla: frase «Perdida de guardapolvo»');
select is((select target_en from public.translation_glossary where kind = 'term' and source_es = 'borde de ataque'),
  'leading edge (LE)', 'semilla: borde de ataque');
select is((select (value ->> 'dirty')::boolean from public.report_settings where key = 'deepl_glossary'), true,
  'la semilla deja el glosario de DeepL pendiente de sincronizar');

update public.report_settings set value = '{"id": "g-1", "dirty": false}'::jsonb where key = 'deepl_glossary';

select tests.login_as(:'mgr_a');
select is((select count(*) from public.translation_glossary), 0::bigint, 'cliente no lee el glosario');
select throws_ok($$insert into public.translation_glossary (source_es, target_en, kind) values ('ala', 'wing', 'term')$$,
  '42501', null, 'cliente no escribe en el glosario');
select is(tests.affected($$update public.translation_glossary set target_en = 'x'$$), 0::bigint, 'cliente no actualiza el glosario');
select throws_ok('truncate public.translation_glossary', '42501', null, 'cliente no vacía el glosario');
select tests.logout();
select is((select (value ->> 'dirty')::boolean from public.report_settings where key = 'deepl_glossary'), false,
  'intentos rechazados no ensucian el glosario');

select tests.login_as(:'tech_a');
select ok((select count(*) >= 20 from public.translation_glossary), 'personal lee el glosario');
select lives_ok($$insert into public.translation_glossary (source_es, target_en, kind) values ('ala', 'wing', 'term')$$,
  'personal inserta en el glosario');
select tests.logout();
select is((select value from public.report_settings where key = 'deepl_glossary'), '{"id": "g-1", "dirty": true}'::jsonb,
  'insert: dirty = true y se conserva el id del glosario');

update public.report_settings set value = '{"id": "g-1", "dirty": false}'::jsonb where key = 'deepl_glossary';
select tests.login_as(:'admin');
select is(tests.affected($$update public.translation_glossary set target_en = 'wing (blade)' where source_es = 'ala'$$), 1::bigint,
  'personal actualiza el glosario');
select tests.logout();
select is((select (value ->> 'dirty')::boolean from public.report_settings where key = 'deepl_glossary'), true, 'update: dirty = true');

update public.report_settings set value = '{"id": "g-1", "dirty": false}'::jsonb where key = 'deepl_glossary';
select tests.login_as(:'admin');
select is(tests.affected($$delete from public.translation_glossary where source_es = 'ala'$$), 1::bigint, 'personal borra del glosario');
select tests.logout();
select is((select (value ->> 'dirty')::boolean from public.report_settings where key = 'deepl_glossary'), true, 'delete: dirty = true');

select throws_ok($$insert into public.translation_glossary (source_es, target_en, kind) values ('RAÍZ', 'root', 'term')$$,
  '23505', null, 'un término por (tipo, minúsculas)');
select throws_ok($$insert into public.translation_glossary (source_es, target_en, kind) values (' ala ', 'wing', 'term')$$,
  '23514', null, 'el glosario no guarda espacios al inicio o al final');

-- Solo los términos van al glosario de DeepL: insertar, cambiar o borrar una frase no lo deja pendiente
update public.report_settings set value = '{"id": "g-1", "dirty": false}'::jsonb where key = 'deepl_glossary';
select tests.login_as(:'admin');
select lives_ok($$insert into public.translation_glossary (source_es, target_en, kind) values ('Grieta en la raíz', 'Crack at the root', 'phrase')$$,
  'personal inserta una frase');
select is(tests.affected($$update public.translation_glossary set target_en = 'Root crack' where kind = 'phrase' and source_es = 'Grieta en la raíz'$$),
  1::bigint, 'personal actualiza una frase');
select is(tests.affected($$delete from public.translation_glossary where kind = 'phrase' and source_es = 'Grieta en la raíz'$$),
  1::bigint, 'personal borra una frase');
select tests.logout();
select is((select (value ->> 'dirty')::boolean from public.report_settings where key = 'deepl_glossary'), false,
  'frases: insert, update y delete no ensucian el glosario de DeepL');
select tests.login_as(:'admin');
select is(tests.affected($$update public.translation_glossary set kind = 'phrase' where kind = 'term' and source_es = 'adhesivo'$$),
  1::bigint, 'personal convierte un término en frase');
select tests.logout();
select is((select (value ->> 'dirty')::boolean from public.report_settings where key = 'deepl_glossary'), true,
  'un término que pasa a frase sí ensucia el glosario (sale del glosario de DeepL)');

-- ---- drone_models ------------------------------------------------------------------------------------------------------
select tests.login_as(:'mgr_a');
select is((select resolution_mp from public.drone_models where name = 'DJI Matrice 4E'), 20::numeric, 'cliente lee drone_models (semilla)');
select throws_ok($$insert into public.drone_models (name) values ('Otro dron')$$, '42501', null, 'cliente no inserta en drone_models');
select tests.logout();

select tests.login_as(:'tech_a');
select lives_ok($$insert into public.drone_models (name, manufacturer) values ('DJI Matrice 400', 'DJI')$$, 'personal inserta en drone_models');
select throws_ok($$insert into public.drone_models (name) values ('dji matrice 4e')$$, '23505', null,
  'un dron por nombre, sin distinguir mayúsculas');
select tests.logout();

-- ---- inspection_reports.missing_images (imágenes que fallaron al generar; > 0 → se reintenta a los 15 min) ----------
select col_type_is('public', 'inspection_reports', 'missing_images', 'integer', 'inspection_reports.missing_images es integer');
select col_not_null('public', 'inspection_reports', 'missing_images', 'inspection_reports.missing_images no admite null');
select col_default_is('public', 'inspection_reports', 'missing_images', '0', 'inspection_reports.missing_images vale 0 por omisión');

-- ---- Storage ---------------------------------------------------------------------------------------------------------
select is((select public from storage.buckets where id = 'inspection-reports'), false, 'bucket inspection-reports existe y es privado');
select tests.login_as(:'admin');
select throws_ok(format('insert into storage.objects (bucket_id, name) values (''inspection-reports'', %L)', :'org_a' || '/r.pdf'),
  '42501', null, 'ni el admin sube a inspection-reports (solo service role)');
select tests.logout();

-- ---- Funciones -------------------------------------------------------------------------------------------------------
select ok((select bool_and(prosecdef and proconfig = array['search_path=""']) from pg_proc
  where oid in ('public.report_access(uuid)'::regprocedure, 'private.can_download_report(uuid)'::regprocedure,
    'private.mark_glossary_dirty()'::regprocedure)),
  'funciones security definer con search_path vacío');
select ok(not has_function_privilege('anon', 'public.report_access(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.report_access(uuid)', 'execute'), 'report_access: authenticated sí, anon no');
select ok((select bool_and(c.relrowsecurity) from pg_class c
  where c.oid in ('public.drone_models'::regclass, 'public.translation_glossary'::regclass, 'public.finding_translations'::regclass,
    'public.inspection_reports'::regclass, 'public.report_downloads'::regclass, 'public.report_settings'::regclass)),
  'RLS activado en las seis tablas');
select ok((select bool_and(not has_table_privilege(r, c, 'truncate') and not has_table_privilege('anon', c, 'select'))
  from unnest(array['public.drone_models', 'public.translation_glossary', 'public.finding_translations',
    'public.inspection_reports', 'public.report_downloads', 'public.report_settings']) c, unnest(array['anon', 'authenticated']) r),
  'anon sin acceso y nadie con truncate en las seis tablas');

select * from finish();
rollback;
