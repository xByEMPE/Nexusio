-- Registro de cambios solo admin y presencia en la app (entrega 5).
-- 1) change_log_select (antes: 20261122000100) queda en private.is_admin(): el técnico deja de leer el historial.
-- 2) pilot_app_presence: una fila por usuario con su última entrada a la app (versión y equipo). Solo se escribe con
--    app_report_presence; la leen el propio usuario y el admin. El Gerente la ve a través de portal_client_pilots.
-- 3) private.client_pilots y portal_client_pilots (antes: 20261216000300) agregan app_last_seen_at, app_version y
--    app_device (nulos si nunca entró).

-- 1) Registro de cambios
drop policy change_log_select on public.change_log;
create policy change_log_select on public.change_log for select to authenticated
  using ((select private.is_admin()));

-- 2) Presencia en la app
create table public.pilot_app_presence (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  last_seen_at timestamptz not null,
  version_name text not null check (length(version_name) <= 40),
  version_code int not null check (version_code > 0),
  device_model text check (length(device_model) <= 80)
);
alter table public.pilot_app_presence enable row level security;
create policy pilot_app_presence_select on public.pilot_app_presence for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_admin()));
revoke all on public.pilot_app_presence from anon;
revoke insert, update, delete on public.pilot_app_presence from authenticated;

-- La app reporta la entrada del usuario actual (piloto, Gerente que vuela o personal): upsert de su propia fila
create or replace function public.app_report_presence(p_version_code int, p_version_name text, p_device_model text)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid());
begin
  -- Una cuenta desactivada con un JWT aún válido no actualiza su línea «App»
  if v_uid is null or not private.is_active_user() then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_version_code is null or p_version_code <= 0
     or p_version_name is null or length(p_version_name) > 40
     or length(p_device_model) > 80 then
    raise exception 'presence_invalid' using errcode = '22023';
  end if;
  insert into public.pilot_app_presence (user_id, last_seen_at, version_name, version_code, device_model)
  values (v_uid, now(), p_version_name, p_version_code, p_device_model)
  on conflict (user_id) do update set
    last_seen_at = excluded.last_seen_at,
    version_name = excluded.version_name,
    version_code = excluded.version_code,
    device_model = excluded.device_model;
end $$;
revoke execute on function public.app_report_presence(int, text, text) from public, anon;
grant execute on function public.app_report_presence(int, text, text) to authenticated;

-- 3) Personal del cliente (antes: 20261216000300), con la presencia en la app
create or replace function private.client_pilots(p_org uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_agg(jsonb_build_object(
      'user_id', pr.id,
      'full_name', pr.full_name,
      'email', pr.email,
      'is_active', pr.is_active,
      'is_manager', m.role = 'client_manager',
      'license_number', pp.license_number,
      'flight_seconds', (select coalesce(sum(f.seconds), 0)::bigint from public.pilot_flight_logs f where f.user_id = pr.id),
      'projects', coalesce((select jsonb_agg(jsonb_build_object('id', pj.id, 'name', pj.name) order by pj.name, pj.id)
        from public.project_assignments a join public.projects pj on pj.id = a.project_id
        where a.user_id = pr.id and pj.organization_id = p_org), '[]'::jsonb),
      'app_last_seen_at', ap.last_seen_at,
      'app_version', ap.version_name,
      'app_device', ap.device_model
    ) order by pr.email, pr.id)
    from public.organization_members m
    join public.profiles pr on pr.id = m.user_id
    left join public.pilot_profiles pp on pp.user_id = pr.id
    left join public.pilot_app_presence ap on ap.user_id = pr.id
    where m.organization_id = p_org and private.is_client_flyer(p_org, m.user_id)), '[]'::jsonb);
$$;

create or replace function public.portal_client_pilots(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_org_member(p_org, array['client_manager']::public.org_member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'user_id', p -> 'user_id', 'full_name', p -> 'full_name', 'email', p -> 'email',
      'is_active', p -> 'is_active', 'is_manager', p -> 'is_manager', 'license_number', p -> 'license_number',
      'flight_seconds', p -> 'flight_seconds', 'projects', p -> 'projects',
      'app_last_seen_at', p -> 'app_last_seen_at', 'app_version', p -> 'app_version', 'app_device', p -> 'app_device')
      order by t.ord)
    from jsonb_array_elements(private.client_pilots(p_org)) with ordinality t(p, ord)), '[]'::jsonb);
end $$;
