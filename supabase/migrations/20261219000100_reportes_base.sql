-- Reportes de daños (PDF/Excel, ES/EN): tablas, bucket privado y regla de acceso. El servidor genera, guarda y
-- registra con el service role; los usuarios solo preguntan si pueden descargar (report_access) y el personal
-- NEXUS administra drones, diccionario y traducciones.

-- ---- Drones (ficha técnica del equipo en el reporte) ------------------------------------------------------------
create table public.drone_models (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  manufacturer text,
  sensor text,
  resolution_mp numeric,
  aperture text,
  shutter text,
  focal text,
  notes_es text,
  notes_en text,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references public.profiles (id) on delete set null
);
-- Un dron por nombre sin distinguir mayúsculas (el reporte lo busca con ilike).
create unique index drone_models_name_key on public.drone_models (lower(name));
create trigger drone_models_updated_at before update on public.drone_models
  for each row execute function private.set_updated_at();

alter table public.drone_models enable row level security;
create policy drone_models_select on public.drone_models for select to authenticated using (true);
create policy drone_models_insert on public.drone_models for insert to authenticated with check (private.is_staff());
create policy drone_models_update on public.drone_models for update to authenticated
  using (private.is_staff()) with check (private.is_staff());
create policy drone_models_delete on public.drone_models for delete to authenticated using (private.is_staff());
revoke all on public.drone_models from anon, authenticated;
grant select, insert, update, delete on public.drone_models to authenticated;

insert into public.drone_models (name, manufacturer, sensor, resolution_mp, aperture, shutter, updated_by)
values ('DJI Matrice 4E', 'DJI', 'CMOS 4/3"', 20, 'f/2.8–f/11', 'Mecánico / Mechanical', null);

-- ---- Diccionario de traducción ES→EN (también se sincroniza como glosario de DeepL) -----------------------------
create table public.translation_glossary (
  id uuid primary key default gen_random_uuid(),
  source_es text not null check (length(btrim(source_es)) > 0),
  target_en text not null check (length(btrim(target_en)) > 0),
  check (source_es = btrim(source_es) and target_en = btrim(target_en)),
  kind text not null default 'term' check (kind in ('term', 'phrase')),
  notes text,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references public.profiles (id) on delete set null
);
create unique index translation_glossary_kind_source_key on public.translation_glossary (kind, lower(source_es));
create trigger translation_glossary_updated_at before update on public.translation_glossary
  for each row execute function private.set_updated_at();

alter table public.translation_glossary enable row level security;
create policy translation_glossary_select on public.translation_glossary for select to authenticated using (private.is_staff());
create policy translation_glossary_insert on public.translation_glossary for insert to authenticated with check (private.is_staff());
create policy translation_glossary_update on public.translation_glossary for update to authenticated
  using (private.is_staff()) with check (private.is_staff());
create policy translation_glossary_delete on public.translation_glossary for delete to authenticated using (private.is_staff());
revoke all on public.translation_glossary from anon, authenticated;
grant select, insert, update, delete on public.translation_glossary to authenticated;

-- ---- Ajustes del servidor (sin políticas: solo service role) -----------------------------------------------------
-- Claves: deepl_glossary = {id: string|null, dirty: boolean}
create table public.report_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.report_settings enable row level security;
revoke all on public.report_settings from anon, authenticated;

-- Un cambio en los TÉRMINOS del diccionario deja el glosario de DeepL pendiente de sincronizar (conserva su id): solo
-- los términos van a DeepL; las frases se aplican en el servidor. Cuenta la fila antes o después del cambio (un término
-- que pasa a frase sale del glosario). Por fila: un update o delete que RLS deja en 0 filas no lo marca.
create or replace function private.mark_glossary_dirty() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not ((tg_op <> 'INSERT' and old.kind = 'term') or (tg_op <> 'DELETE' and new.kind = 'term')) then
    return null;
  end if;
  insert into public.report_settings (key, value) values ('deepl_glossary', '{"id": null, "dirty": true}'::jsonb)
  on conflict (key) do update
    set value = jsonb_set(public.report_settings.value, '{dirty}', 'true'::jsonb, true), updated_at = now();
  return null;
end $$;
revoke execute on function private.mark_glossary_dirty() from public, anon, authenticated;

create trigger translation_glossary_dirty after insert or update or delete on public.translation_glossary
  for each row execute function private.mark_glossary_dirty();

insert into public.translation_glossary (source_es, target_en, kind, updated_by) values
  ('raíz', 'root', 'term', null),
  ('borde de ataque', 'leading edge (LE)', 'term', null),
  ('borde de salida', 'trailing edge (TE)', 'term', null),
  ('lado de presión', 'pressure side (PS)', 'term', null),
  ('lado de succión', 'suction side (SS)', 'term', null),
  ('carcasa', 'shell', 'term', null),
  ('larguero', 'spar cap', 'term', null),
  ('erosión', 'erosion', 'term', null),
  ('fisura', 'crack', 'term', null),
  ('delaminación', 'delamination', 'term', null),
  ('impacto de rayo', 'lightning strike', 'term', null),
  ('receptor', 'receptor', 'term', null),
  ('guardapolvo', 'dust boot', 'term', null),
  ('suciedad', 'contamination', 'term', null),
  ('pintura faltante', 'missing paint', 'term', null),
  ('punta', 'tip', 'term', null),
  ('pala', 'blade', 'term', null),
  ('alma de cortante', 'shear web', 'term', null),
  ('adhesivo', 'adhesive', 'term', null),
  ('laminado', 'laminate', 'term', null),
  ('coat', 'coating', 'term', null),
  ('Perdida de guardapolvo', 'Dust boot missing', 'phrase', null);

-- ---- Traducción al inglés de cada comentario de daño --------------------------------------------------------------
-- El servidor escribe con service role; el personal corrige a mano (origin = 'manual').
create table public.finding_translations (
  finding_id uuid not null references public.findings (id) on delete cascade,
  language text not null check (language = 'en'),
  source_hash text not null,
  text text not null,
  origin text not null check (origin in ('dictionary', 'deepl', 'manual')),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references public.profiles (id) on delete set null,
  primary key (finding_id, language)
);
create trigger finding_translations_updated_at before update on public.finding_translations
  for each row execute function private.set_updated_at();

alter table public.finding_translations enable row level security;
-- Personal NEXUS que ve el daño (admin o técnico asignado al proyecto), con la misma regla que findings
create policy finding_translations_select on public.finding_translations for select to authenticated
  using (exists (select 1 from public.findings f where f.id = finding_id
    and private.is_staff() and private.can_see_finding(f.project_id, f.inspection_id, f.status)));
create policy finding_translations_insert on public.finding_translations for insert to authenticated
  with check (exists (select 1 from public.findings f where f.id = finding_id
    and private.is_staff() and private.can_see_finding(f.project_id, f.inspection_id, f.status)));
create policy finding_translations_update on public.finding_translations for update to authenticated
  using (exists (select 1 from public.findings f where f.id = finding_id
    and private.is_staff() and private.can_see_finding(f.project_id, f.inspection_id, f.status)))
  with check (exists (select 1 from public.findings f where f.id = finding_id
    and private.is_staff() and private.can_see_finding(f.project_id, f.inspection_id, f.status)));
revoke all on public.finding_translations from anon, authenticated;
grant select, insert, update on public.finding_translations to authenticated;

-- ---- Reportes guardados (uno por inspección, idioma y formato) ------------------------------------------------------
create table public.inspection_reports (
  id uuid primary key default gen_random_uuid(),
  inspection_id uuid not null references public.inspections (id) on delete cascade,
  project_id uuid not null,
  language text not null check (language in ('es', 'en')),
  format text not null check (format in ('pdf', 'xlsx')),
  data_hash text,
  storage_path text,
  report_code text,
  size_bytes bigint,
  generated_at timestamptz,
  generated_by uuid,
  generating_since timestamptz,
  last_translate_attempt_at timestamptz,
  untranslated_count int not null default 0,
  -- Imágenes que debían salir y fallaron (descarga o proceso); con > 0 el archivo se regenera pasados 15 min.
  missing_images int not null default 0,
  unique (inspection_id, language, format)
);
alter table public.inspection_reports enable row level security;
-- El admin ve todo; el técnico, solo los proyectos que lee
create policy inspection_reports_select on public.inspection_reports for select to authenticated
  using ((select private.is_admin()) or ((select private.is_staff()) and private.can_read_project(project_id)));
-- Sin políticas de escritura: solo el service role
revoke all on public.inspection_reports from anon, authenticated;
grant select on public.inspection_reports to authenticated;

-- ---- Registro de descargas (solo lo lee el personal NEXUS) ----------------------------------------------------------
create table public.report_downloads (
  id bigint generated always as identity primary key,
  report_id uuid references public.inspection_reports (id) on delete set null,
  inspection_id uuid,
  project_id uuid,
  user_id uuid,
  language text,
  format text,
  data_hash text,
  downloaded_at timestamptz not null default now()
);
create index report_downloads_downloaded_at_idx on public.report_downloads (downloaded_at desc);
create index report_downloads_report_idx on public.report_downloads (report_id);
create index report_downloads_inspection_idx on public.report_downloads (inspection_id, downloaded_at desc);
alter table public.report_downloads enable row level security;
-- El admin ve el registro completo; el técnico, solo el de los proyectos que lee. Los clientes nunca.
create policy report_downloads_select on public.report_downloads for select to authenticated
  using ((select private.is_admin()) or ((select private.is_staff()) and private.can_read_project(project_id)));
-- Sin políticas de escritura: solo el service role
revoke all on public.report_downloads from anon, authenticated;
grant select on public.report_downloads to authenticated;

-- ---- Storage: bucket privado, sin políticas para usuarios (lo lee y escribe el service role) ------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('inspection-reports', 'inspection-reports', false, null,
  array['application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
on conflict (id) do update set
  public = false,
  file_size_limit = null,
  allowed_mime_types = excluded.allowed_mime_types;

-- ---- Acceso a la descarga ------------------------------------------------------------------------------------------
-- Inspección aprobada y no en borrado (para nadie, ni el admin); personal NEXUS que lee el proyecto, o lector
-- del cliente (Gerente o Lector registrado; el piloto del cliente no). Nadie más.
create or replace function private.can_download_report(i uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select n.status = 'approved'
      and not private.inspection_is_deleting(n.id)
      and ((private.is_staff() and private.can_read_project(n.project_id))
        or private.is_client_reader(n.project_id))
    from public.inspections n where n.id = i), false);
$$;

create or replace function public.report_access(p_inspection uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.can_download_report(p_inspection);
$$;

revoke all on function private.can_download_report(uuid), public.report_access(uuid) from public, anon;
grant execute on function private.can_download_report(uuid), public.report_access(uuid) to authenticated;
