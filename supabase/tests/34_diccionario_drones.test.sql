begin;
\ir helpers.psql
select plan(33);

select w ->> 'project_a' as project_a, w ->> 'project_b' as project_b, w ->> 'inspection_a' as insp_a,
  w ->> 'inspection_b' as insp_b, w ->> 'admin' as admin, w ->> 'tech_b' as tech_b
from (select tests.make_world() as w) s \gset

-- ---- normalize_drone_name ----------------------------------------------------------------------------------------
select is(private.normalize_drone_name(' dji  MATRICE 4e '), 'matrice 4e', 'normaliza espacios, mayúsculas y prefijo dji');
select is(private.normalize_drone_name('DJI'), 'dji', '«DJI» solo no pierde el prefijo (no hay espacio después)');
select is(private.normalize_drone_name(E'Matrice\t350  RTK + Zenmuse H30T'), 'matrice 350 rtk + zenmuse h30t',
  'colapsa tabuladores y rachas de espacios');
select is(private.normalize_drone_name('djimatrice'), 'djimatrice', 'solo quita «dji » con espacio');

select is(private.normalize_drone_name(E'Matrice\r\r4E'), 'matrice 4e', 'colapsa retornos de carro');
select is(private.normalize_drone_name(E'Matrice\f\f4E'), 'matrice 4e', 'colapsa saltos de página');
select is(private.normalize_drone_name(E'Matrice\v\v4E'), 'matrice 4e', 'colapsa tabuladores verticales');
select is(private.normalize_drone_name(E'dji\tMatrice 4E'), 'matrice 4e', 'el prefijo dji también se quita con tabulador');

select ok(exists (select 1 from pg_proc where oid = 'private.normalize_drone_name(text)'::regprocedure
  and exists (select 1 from unnest(proconfig) c where c like 'search_path=%')), 'normalize_drone_name fija search_path');

-- ---- Semilla -----------------------------------------------------------------------------------------------------------
select is((select array_agg(name order by name) from public.drone_models),
  (select array_agg(n order by n) from unnest(array[
    'Matrice 4E', 'Matrice 4T', 'Matrice 5T', 'Mavic 3E', 'Mavic 3T', 'Matrice 30', 'Matrice 30T',
    'Matrice 300 RTK + Zenmuse P1', 'Matrice 300 RTK + Zenmuse H30', 'Matrice 300 RTK + Zenmuse H30T',
    'Matrice 350 RTK + Zenmuse P1', 'Matrice 350 RTK + Zenmuse H30', 'Matrice 350 RTK + Zenmuse H30T',
    'Matrice 400 + Zenmuse P1', 'Matrice 400 + Zenmuse H30', 'Matrice 400 + Zenmuse H30T']) n),
  'semilla: 16 entradas con los nombres esperados');
select is((select resolution_mp from public.drone_models where name = 'Matrice 4E'), 48::numeric, 'Matrice 4E: 48 MP');
select is((select focal from public.drone_models where name = 'Matrice 4E'), '70 mm equiv.', 'Matrice 4E: focal');
select is((select shutter from public.drone_models where name = 'Matrice 4E'), '2–1/8000 s', 'Matrice 4E: obturador');
select is((select count(*) from public.drone_models where name = 'DJI Matrice 4E'), 0::bigint, 'ya no existe «DJI Matrice 4E»');

-- ---- Duplicados ----------------------------------------------------------------------------------------------------------
select throws_ok($$insert into public.drone_models (name) values ('dji  matrice 4E')$$, '23505', null,
  'un nombre que normalizado ya existe se rechaza');

-- ---- Renombre de admin ---------------------------------------------------------------------------------------------------
update public.projects set default_drone_model = ' DJI Matrice 4E' where id = :'project_a';
update public.inspections set drone_model = 'matrice 4e' where id = :'insp_a';
update public.inspections set drone_model = 'Matrice 4T' where id = :'insp_b';

select tests.login_as(:'admin');
select is(tests.affected($$update public.drone_models set name = 'Matrice 4E Enterprise' where name = 'Matrice 4E'$$), 1::bigint,
  'admin renombra «Matrice 4E»');
select tests.logout();
select is((select default_drone_model from public.projects where id = :'project_a'), 'Matrice 4E Enterprise',
  'renombre: el proyecto con el nombre en otra forma se actualiza');
select is((select drone_model from public.inspections where id = :'insp_a'), 'Matrice 4E Enterprise',
  'renombre: la inspección con el nombre en otra forma se actualiza');
select is((select drone_model from public.inspections where id = :'insp_b'), 'Matrice 4T', 'renombre: otra inspección no cambia');

-- ---- Renombre de técnico (no lee project_a) ------------------------------------------------------------------------------
update public.inspections set drone_model = 'dji matrice 30' where id = :'insp_a';
update public.projects set default_drone_model = 'DJI  matrice 30' where id = :'project_a';
select tests.login_as(:'tech_b');
select is((select count(*) from public.inspections where id = :'insp_a'), 0::bigint, 'tech_b no lee la inspección de project_a');
select is(tests.affected($$update public.drone_models set name = 'Matrice 30 Plus' where name = 'Matrice 30'$$), 1::bigint,
  'técnico renombra «Matrice 30»');
select tests.logout();
select is((select drone_model from public.inspections where id = :'insp_a'), 'Matrice 30 Plus',
  'renombre de técnico: actualiza la inspección de un proyecto que no lee');
select is((select default_drone_model from public.projects where id = :'project_a'), 'Matrice 30 Plus',
  'renombre de técnico: actualiza el dron por defecto de un proyecto que no lee');

-- ---- Renombre que choca --------------------------------------------------------------------------------------------------
select tests.login_as(:'admin');
select throws_ok($$update public.drone_models set name = 'matrice 4e enterprise' where name = 'Matrice 4T'$$, '23505', null,
  'un renombre que choca con otra entrada se rechaza');
select tests.logout();
select is((select drone_model from public.inspections where id = :'insp_b'), 'Matrice 4T', 'el renombre rechazado no toca inspecciones');

-- ---- Renombre que solo cambia mayúsculas o el prefijo «DJI » (mismo name_key) -----------------------------------------
update public.projects set default_drone_model = 'matrice 4t' where id = :'project_a';
update public.inspections set drone_model = 'Matrice 4T' where id = :'insp_b';
select tests.login_as(:'admin');
select is(tests.affected($$update public.drone_models set name = 'DJI MATRICE 4T' where name = 'Matrice 4T'$$), 1::bigint,
  'admin renombra «Matrice 4T» solo en mayúsculas y prefijo');
select tests.logout();
select is((select drone_model from public.inspections where id = :'insp_b'), 'DJI MATRICE 4T',
  'mismo name_key: la inspección toma la nueva grafía');
select is((select default_drone_model from public.projects where id = :'project_a'), 'DJI MATRICE 4T',
  'mismo name_key: el proyecto toma la nueva grafía');

-- ---- Borrar una entrada no toca proyectos ni inspecciones -----------------------------------------------------------------
update public.projects set default_drone_model = 'Mavic 3E' where id = :'project_a';
update public.inspections set drone_model = 'Mavic 3E' where id = :'insp_b';
select tests.login_as(:'admin');
select is(tests.affected($$delete from public.drone_models where name = 'Mavic 3E'$$), 1::bigint, 'admin borra «Mavic 3E»');
select tests.logout();
select is((select default_drone_model from public.projects where id = :'project_a'), 'Mavic 3E',
  'borrar una entrada deja intacto el dron por defecto del proyecto');
select is((select drone_model from public.inspections where id = :'insp_b'), 'Mavic 3E',
  'borrar una entrada deja intacto el dron de la inspección');

-- ---- Permisos ------------------------------------------------------------------------------------------------------------
select ok(not has_function_privilege('anon', 'private.propagate_drone_rename()', 'execute')
  and not has_function_privilege('authenticated', 'private.propagate_drone_rename()', 'execute'),
  'propagate_drone_rename: ni anon ni authenticated ejecutan');
select tests.login_anon();
select throws_ok('select private.propagate_drone_rename()', '42501', null, 'anon no ejecuta propagate_drone_rename');
select tests.logout();

select * from finish();
rollback;
