-- App de vuelo: el piloto del cliente deja de leer tablas (proyectos, sitios, activos, specs, inspecciones, fotos,
-- organizaciones) y usa solo RPC acotadas. Se añade el perfil del piloto y su tiempo de vuelo.

-- can_read_project / can_read_org vuelven a la definición previa a la rama de piloto (20261211000200)
create or replace function private.can_read_project(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin() or private.is_assigned(p)
    or private.is_org_member(private.org_of_project(p));
$$;

create or replace function private.can_read_org(o uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin() or private.is_org_member(o) or exists (
    select 1 from public.project_assignments a
    join public.projects pj on pj.id = a.project_id
    join public.profiles pr on pr.id = a.user_id
    where a.user_id = (select auth.uid()) and pr.is_active
      and pr.platform_role in ('technician', 'service') and pj.organization_id = o);
$$;

alter table public.licenses alter column lease_size set default 10;

-- La política leía projects con RLS del usuario: sin acceso directo a projects el piloto perdía su asignación.
-- Se usa org_of_project (security definer), sin cambiar el resultado.
drop policy assignments_select on public.project_assignments;
create policy assignments_select on public.project_assignments for select to authenticated
  using (private.is_admin() or (user_id = (select auth.uid()) and (
    exists (select 1 from public.profiles pr where pr.id = project_assignments.user_id and pr.is_active
      and pr.platform_role in ('technician', 'service'))
    or exists (select 1 from public.profiles pr
      join public.organization_members m on m.user_id = pr.id
      where pr.id = project_assignments.user_id and pr.is_active and m.role = 'client_pilot'
        and m.organization_id = private.org_of_project(project_assignments.project_id)))));

-- Perfil del piloto: el número de licencia lo captura el admin (portal)
create table public.pilot_profiles (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  license_number text check (length(license_number) <= 64),
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);
create trigger pilot_profiles_updated_at before update on public.pilot_profiles
  for each row execute function private.set_updated_at();

-- Tiempo de vuelo: solo se escribe con app_log_flight
create table public.pilot_flight_logs (
  id uuid primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  seconds int not null check (seconds between 1 and 86400),
  started_at timestamptz not null,
  source text not null check (source in ('app', 'manual')),
  project_id uuid references public.projects (id) on delete set null,
  asset_id uuid references public.assets (id) on delete set null,
  aircraft_serial text check (length(aircraft_serial) <= 128),
  received_at timestamptz not null default now()
);
create index pilot_flight_logs_user_idx on public.pilot_flight_logs (user_id, started_at);

alter table public.pilot_profiles enable row level security;
alter table public.pilot_flight_logs enable row level security;

create policy pilot_profiles_select on public.pilot_profiles for select to authenticated
  using (user_id = (select auth.uid()) or private.is_admin());
create policy pilot_profiles_insert on public.pilot_profiles for insert to authenticated with check (private.is_admin());
create policy pilot_profiles_update on public.pilot_profiles for update to authenticated
  using (private.is_admin()) with check (private.is_admin());
create policy pilot_profiles_delete on public.pilot_profiles for delete to authenticated using (private.is_admin());

create policy pilot_flight_logs_select on public.pilot_flight_logs for select to authenticated
  using (user_id = (select auth.uid()) or private.is_admin());

revoke all on public.pilot_profiles, public.pilot_flight_logs from anon;
revoke insert, update, delete on public.pilot_flight_logs from authenticated;

-- Proyectos donde el usuario vuela (admin: todos), sin archivados
create or replace function public.app_flight_projects() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', pj.id,
    'name', pj.name,
    'client', o.name,
    'wind_farm', coalesce((select string_agg(s.name, ', ' order by s.name)
      from public.project_sites ps join public.sites s on s.id = ps.site_id where ps.project_id = pj.id), ''),
    'site_ids', coalesce((select jsonb_agg(ps.site_id order by ps.site_id)
      from public.project_sites ps where ps.project_id = pj.id), '[]'::jsonb),
    'is_client_pilot', private.is_client_pilot_assigned(pj.id) and not (private.is_assigned(pj.id) or private.is_admin()),
    'license', (select jsonb_build_object('package', l.package, 'status', l.status)
      from public.licenses l where l.project_id = pj.id)
  ) order by pj.created_at desc), '[]'::jsonb)
  from public.projects pj
  join public.organizations o on o.id = pj.organization_id
  where pj.status <> 'archived' and (private.is_admin() or private.can_fly_project(pj.id));
$$;

create or replace function public.app_project_turbines(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (private.is_admin() or private.can_fly_project(p_project)) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'turbines', coalesce((select jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name,
        'wind_turbine_specs', jsonb_build_object('blade_length_m', w.blade_length_m)) order by a.name)
      from public.assets a
      join public.project_sites ps on ps.site_id = a.site_id and ps.project_id = p_project
      left join public.wind_turbine_specs w on w.asset_id = a.id
      where a.kind = 'wind_turbine'), '[]'::jsonb),
    'inspections', coalesce((select jsonb_agg(jsonb_build_object(
        'asset_id', i.asset_id, 'status', i.status, 'inspected_at', i.inspected_at, 'blade_length_m', i.blade_length_m)
        order by i.created_at)
      from public.inspections i where i.project_id = p_project
        and (i.deleting_at is null or private.is_admin())), '[]'::jsonb));
end $$;

create or replace function public.app_project_wtgm(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (private.is_admin() or private.can_fly_project(p_project)) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', a.id, 'wind_farm', s.name, 'manufacturer', w.manufacturer, 'wtg_model', w.model,
      'tower_height_m', w.hub_height_m, 'rotor_diameter_m', w.rotor_diameter_m,
      'blade_length_m', w.blade_length_m, 'created_at', null) order by s.name, a.name)
    from public.assets a
    join public.project_sites ps on ps.site_id = a.site_id and ps.project_id = p_project
    join public.sites s on s.id = a.site_id
    join public.wind_turbine_specs w on w.asset_id = a.id
    where a.kind = 'wind_turbine' and w.wtgm is not null), '[]'::jsonb);
end $$;

create or replace function public.app_turbine_wtgm(p_asset uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.assets a
    join public.project_sites ps on ps.site_id = a.site_id
    where a.id = p_asset and (private.is_admin() or private.can_fly_project(ps.project_id))) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  return (select w.wtgm from public.wind_turbine_specs w where w.asset_id = p_asset);
end $$;

create or replace function public.app_my_pilot_profile() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'full_name', pr.full_name,
    'license_number', pp.license_number,
    'flight_seconds', coalesce((select sum(f.seconds) from public.pilot_flight_logs f where f.user_id = pr.id), 0)::bigint)
  from public.profiles pr
  left join public.pilot_profiles pp on pp.user_id = pr.id
  where pr.id = (select auth.uid());
$$;

-- Registra tiempo de vuelo del usuario actual; atómica y idempotente por id
create or replace function public.app_log_flight(p_entries jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  e jsonb;
  v_id uuid; v_seconds int; v_started timestamptz; v_source text;
  v_project uuid; v_asset uuid; v_serial text;
  v_applied int := 0; v_dups int := 0; v_n int;
begin
  if v_uid is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) > 200 then
    raise exception 'flight_log_invalid' using errcode = '22023';
  end if;

  -- Valida todo antes de insertar nada
  for e in select value from jsonb_array_elements(p_entries) loop
    begin
      if jsonb_typeof(e) is distinct from 'object'
         or jsonb_typeof(e -> 'id') is distinct from 'string' or jsonb_typeof(e -> 'started_at') is distinct from 'string'
         or jsonb_typeof(e -> 'seconds') is distinct from 'number' or jsonb_typeof(e -> 'source') is distinct from 'string'
         or coalesce(jsonb_typeof(e -> 'project_id'), 'null') not in ('string', 'null')
         or coalesce(jsonb_typeof(e -> 'asset_id'), 'null') not in ('string', 'null')
         or coalesce(jsonb_typeof(e -> 'aircraft_serial'), 'null') not in ('string', 'null') then
        raise exception 'flight_log_invalid' using errcode = '22023';
      end if;
      if (e ->> 'seconds') !~ '^[0-9]{1,6}$' then
        raise exception 'flight_log_invalid' using errcode = '22023';
      end if;
      v_id := (e ->> 'id')::uuid;
      v_seconds := (e ->> 'seconds')::int;
      v_started := (e ->> 'started_at')::timestamptz;
      v_source := e ->> 'source';
      v_project := (e ->> 'project_id')::uuid;
      v_asset := (e ->> 'asset_id')::uuid;
      v_serial := e ->> 'aircraft_serial';
      if v_seconds not between 1 and 86400 or v_source not in ('app', 'manual') or length(v_serial) > 128
         or (v_project is not null and not (private.is_admin() or private.can_fly_project(v_project)))
         or (v_asset is not null and not exists (select 1 from public.assets a where a.id = v_asset)) then
        raise exception 'flight_log_invalid' using errcode = '22023';
      end if;
    exception when others then
      raise exception 'flight_log_invalid' using errcode = '22023';
    end;
  end loop;

  for e in select value from jsonb_array_elements(p_entries) loop
    insert into public.pilot_flight_logs (id, user_id, seconds, started_at, source, project_id, asset_id, aircraft_serial)
    values ((e ->> 'id')::uuid, v_uid, (e ->> 'seconds')::int, (e ->> 'started_at')::timestamptz, e ->> 'source',
      (e ->> 'project_id')::uuid, (e ->> 'asset_id')::uuid, e ->> 'aircraft_serial')
    on conflict (id) do nothing;
    get diagnostics v_n = row_count;
    v_applied := v_applied + v_n;
    v_dups := v_dups + (1 - v_n);
  end loop;

  return jsonb_build_object('applied', v_applied, 'duplicates', v_dups,
    'flight_seconds', (select coalesce(sum(f.seconds), 0)::bigint from public.pilot_flight_logs f where f.user_id = v_uid));
end $$;

revoke execute on function public.app_flight_projects(), public.app_project_turbines(uuid), public.app_project_wtgm(uuid),
  public.app_turbine_wtgm(uuid), public.app_my_pilot_profile(), public.app_log_flight(jsonb) from public, anon;
grant execute on function public.app_flight_projects(), public.app_project_turbines(uuid), public.app_project_wtgm(uuid),
  public.app_turbine_wtgm(uuid), public.app_my_pilot_profile(), public.app_log_flight(jsonb) to authenticated;
