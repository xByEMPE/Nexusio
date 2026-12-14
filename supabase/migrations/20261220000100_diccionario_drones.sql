-- Diccionario de drones: nombre normalizado (la llave con la que el reporte y los formularios encuentran la ficha),
-- propagación de renombres a proyectos e inspecciones, y las 16 combinaciones dron + cámara.

-- ---- Normalización del nombre (gemela de la función TS del reporte) ---------------------------------------------------
-- 1) cada racha de espacios en blanco pasa a un espacio, 2) sin espacio inicial ni final, 3) minúsculas, 4) sin prefijo «dji ».
create or replace function private.normalize_drone_name(p text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(lower(regexp_replace(regexp_replace(p, '[ \t\n\r\f\v]+', ' ', 'g'), '^ | $', '', 'g')), '^dji ', '')
$$;
revoke execute on function private.normalize_drone_name(text) from public, anon;
grant execute on function private.normalize_drone_name(text) to authenticated, service_role;

drop index public.drone_models_name_key;
alter table public.drone_models
  add column name_key text generated always as (private.normalize_drone_name(name)) stored not null;
create unique index drone_models_name_key_key on public.drone_models (name_key);

-- ---- Un renombre se propaga a proyectos e inspecciones ------------------------------------------------------------------
-- Definer: el técnico que renombra no lee todos los proyectos, y el diccionario debe quedar consistente para todos.
-- Si el nuevo nombre choca con otra entrada, el índice único falla antes y este trigger no llega a correr.
create or replace function private.propagate_drone_rename() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.name is not distinct from new.name then
    return null;
  end if;
  update public.projects set default_drone_model = new.name
    where private.normalize_drone_name(default_drone_model) = old.name_key
      and default_drone_model is distinct from new.name;
  update public.inspections set drone_model = new.name
    where private.normalize_drone_name(drone_model) = old.name_key
      and drone_model is distinct from new.name;
  return null;
end $$;
revoke execute on function private.propagate_drone_rename() from public, anon, authenticated;

create trigger drone_models_propagate_rename after update of name on public.drone_models
  for each row execute function private.propagate_drone_rename();

-- ---- Datos ----------------------------------------------------------------------------------------------------------------
-- Fuentes (especificaciones de DJI; lo que DJI no publica queda vacío):
--   enterprise.dji.com/matrice-4-series/specs
--   enterprise.dji.com/matrice-5t/specs
--   enterprise.dji.com/mavic-3-enterprise/specs
--   enterprise.dji.com/matrice-30/specs
--   enterprise.dji.com/zenmuse-p1/specs
--   enterprise.dji.com/zenmuse-h30-series/specs
--   enterprise.dji.com/matrice-350-rtk/specs
--   enterprise.dji.com/matrice-400/specs

-- La semilla anterior «DJI Matrice 4E» pasa a la ficha de «Matrice 4E» (cámara tele media): si la fila existe se renombra
-- (el trigger propaga el nombre); si no existiera, se crea.
insert into public.drone_models (name, manufacturer, sensor, resolution_mp, aperture, shutter, focal, notes_es, notes_en)
values ('Matrice 4E', 'DJI', 'CMOS 1/1.3"', 48, 'f/2.8', '2–1/8000 s', '70 mm equiv.',
  'Cámara tele media. Además: gran angular 4/3" de 20 MP (24 mm) y teleobjetivo 1/1.5" de 48 MP (168 mm).',
  'Medium tele camera. Also: 4/3" 20 MP wide camera (24 mm) and 1/1.5" 48 MP telephoto (168 mm).')
on conflict (name_key) do update set
  name = excluded.name, manufacturer = excluded.manufacturer, sensor = excluded.sensor,
  resolution_mp = excluded.resolution_mp, aperture = excluded.aperture, shutter = excluded.shutter,
  focal = excluded.focal, notes_es = excluded.notes_es, notes_en = excluded.notes_en;

-- Cámara integrada
insert into public.drone_models (name, manufacturer, sensor, resolution_mp, aperture, shutter, focal, notes_es, notes_en)
values
  ('Matrice 4T', 'DJI', 'CMOS 1/1.3"', 48, 'f/2.8', '2–1/8000 s', '70 mm equiv.',
    'Cámara tele media. Además: gran angular 1/1.3" de 48 MP (24 mm), teleobjetivo 1/1.5" de 48 MP (168 mm) y cámara térmica.',
    'Medium tele camera. Also: 1/1.3" 48 MP wide camera (24 mm), 1/1.5" 48 MP telephoto (168 mm) and thermal camera.'),
  ('Matrice 5T', 'DJI', 'CMOS 1/1.28"', 50, 'f/2.88', '2–1/8000 s', '70 mm equiv.',
    'Cámara tele media. Además: gran angular 1/0.98" de 50 MP (23.5 mm), teleobjetivo y cámara térmica.',
    'Medium tele camera. Also: 1/0.98" 50 MP wide camera (23.5 mm), telephoto and thermal camera.'),
  ('Mavic 3E', 'DJI', 'CMOS 4/3"', 20, 'f/2.8–f/11', 'Mecánico / Mechanical, 8–1/2000 s', '24 mm equiv.',
    'Cámara gran angular. Además: teleobjetivo 1/2" de 12 MP (162 mm).',
    'Wide camera. Also: 1/2" 12 MP telephoto (162 mm).'),
  ('Mavic 3T', 'DJI', 'CMOS 1/2"', 48, 'f/2.8', 'Electrónico / Electronic, 8–1/8000 s', '24 mm equiv.',
    'Cámara gran angular. Además: teleobjetivo 1/2" de 12 MP (162 mm) y cámara térmica 640×512.',
    'Wide camera. Also: 1/2" 12 MP telephoto (162 mm) and 640×512 thermal camera.'),
  ('Matrice 30', 'DJI', 'CMOS 1/2"', 48, 'f/2.8–f/4.2', '1/8000–8 s', '113–405 mm equiv.',
    'Cámara zoom. Además: gran angular 1/2" de 12 MP (24 mm) y telémetro láser.',
    'Zoom camera. Also: 1/2" 12 MP wide camera (24 mm) and laser rangefinder.'),
  ('Matrice 30T', 'DJI', 'CMOS 1/2"', 48, 'f/2.8–f/4.2', '1/8000–8 s', '113–405 mm equiv.',
    'Cámara zoom. Además: gran angular 1/2" de 12 MP (24 mm), cámara térmica 640×512 y telémetro láser.',
    'Zoom camera. Also: 1/2" 12 MP wide camera (24 mm), 640×512 thermal camera and laser rangefinder.')
on conflict (name_key) do nothing;

-- Carga intercambiable: 3 plataformas × 3 cargas = 9 entradas («Matrice 350 RTK + Zenmuse H30T»)
insert into public.drone_models (name, manufacturer, sensor, resolution_mp, aperture, shutter, focal, notes_es, notes_en)
select b.platform || ' ' || c.payload, 'DJI', c.sensor, c.resolution_mp, c.aperture, c.shutter, c.focal, c.notes_es, c.notes_en
from (values ('Matrice 300 RTK'), ('Matrice 350 RTK'), ('Matrice 400')) b (platform)
cross join (values
  ('+ Zenmuse P1', 'Full frame 35.9×24 mm', 45, 'f/2.8–f/16', 'Mecánico / Mechanical, 1/2000–1 s', '24 / 35 / 50 mm',
    'Cámara de formato completo con objetivos intercambiables DJI DL de 24, 35 y 50 mm (f/2.8).',
    'Full-frame camera with interchangeable DJI DL 24, 35 and 50 mm lenses (f/2.8).'),
  ('+ Zenmuse H30', 'CMOS 1/1.8"', 40, 'f/1.6–f/5.2', 'Electrónico / Electronic, 1/8000–2 s', '33.4–809.3 mm equiv.',
    'Cámara zoom. Además: gran angular 1/1.3" de 48 MP (24 mm), telémetro láser y luz auxiliar NIR.',
    'Zoom camera. Also: 1/1.3" 48 MP wide camera (24 mm), laser rangefinder and NIR auxiliary light.'),
  ('+ Zenmuse H30T', 'CMOS 1/1.8"', 40, 'f/1.6–f/5.2', 'Electrónico / Electronic, 1/8000–2 s', '33.4–809.3 mm equiv.',
    'Cámara zoom. Además: gran angular 1/1.3" de 48 MP (24 mm), cámara térmica 1280×1024, telémetro láser y luz auxiliar NIR.',
    'Zoom camera. Also: 1/1.3" 48 MP wide camera (24 mm), 1280×1024 thermal camera, laser rangefinder and NIR auxiliary light.')
) c (payload, sensor, resolution_mp, aperture, shutter, focal, notes_es, notes_en)
on conflict (name_key) do nothing;
