-- Revierte 20261220000100_diccionario_drones.sql, en orden inverso. Los nombres que el trigger ya propagó a proyectos e
-- inspecciones no se devuelven (quedan con el nombre vigente de la entrada).

drop trigger drone_models_propagate_rename on public.drone_models;
drop function private.propagate_drone_rename();
drop index public.drone_models_name_key_key;
alter table public.drone_models drop column name_key;
drop function private.normalize_drone_name(text);
create unique index drone_models_name_key on public.drone_models (lower(name));

-- Quita las 15 entradas nuevas y devuelve «Matrice 4E» a su semilla anterior.
delete from public.drone_models where name <> 'Matrice 4E';
update public.drone_models set
  name = 'DJI Matrice 4E', sensor = 'CMOS 4/3"', resolution_mp = 20, aperture = 'f/2.8–f/11',
  shutter = 'Mecánico / Mechanical', focal = null, notes_es = null, notes_en = null
where name = 'Matrice 4E';
