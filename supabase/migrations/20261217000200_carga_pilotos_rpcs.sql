-- Carga de pilotos (§5.1, §5.3, §5.4): RPC del importador (desktop_*), cierre de carga y reapertura.
-- Todas son security definer y deciden por permiso en la base; el importador no distingue roles.

-- Verifica que la inspección acepte cargas: no cerrada, no aprobada, no en eliminación. Devuelve su proyecto.
create or replace function private.desktop_writable_inspection(p_inspection uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v public.inspections;
begin
  select * into v from public.inspections where id = p_inspection and kind = 'wind_blade';
  if not found or not (private.is_admin() or private.can_upload_project(v.project_id)) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v.upload_closed_at is not null then
    raise exception 'inspection_closed' using errcode = 'P0001';
  end if;
  if v.status = 'approved' then
    raise exception 'inspection_locked' using errcode = 'P0001';
  end if;
  if v.deleting_at is not null then
    raise exception 'inspection_deleting' using errcode = 'P0001';
  end if;
  return v.project_id;
end $$;

-- Proyectos donde el usuario puede cargar (sin archivados)
create or replace function public.desktop_projects() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', pj.id, 'name', pj.name, 'organization_id', pj.organization_id, 'client_name', o.name
  ) order by pj.name, pj.id), '[]'::jsonb)
  from public.projects pj
  join public.organizations o on o.id = pj.organization_id
  where pj.status <> 'archived' and (private.is_admin() or private.can_upload_project(pj.id));
$$;

-- Turbinas del proyecto con sus palas requeridas y su inspección (las cerradas se incluyen: el cliente las filtra)
create or replace function public.desktop_project_turbines(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (private.is_admin() or private.can_upload_project(p_project)) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', a.id, 'name', a.name, 'site_name', s.name, 'lat', a.lat, 'lon', a.lon,
      'required_blades', to_jsonb(private.required_blades(p_project, a.id)),
      'inspection', case when i.id is null then null else jsonb_build_object(
        'id', i.id, 'status', i.status, 'closed_at', i.upload_closed_at) end
    ) order by a.name, a.id)
    from public.assets a
    join public.project_sites ps on ps.site_id = a.site_id and ps.project_id = p_project
    join public.sites s on s.id = a.site_id
    left join public.inspections i on i.project_id = p_project and i.asset_id = a.id and i.kind = 'wind_blade'
    where a.kind = 'wind_turbine' and i.deleting_at is null), '[]'::jsonb);
end $$;

-- Toma (o crea) la inspección de palas de la turbina
create or replace function public.desktop_open_inspection(p_project uuid, p_asset uuid, p_inspection uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v public.inspections; v_created boolean := false;
begin
  if not (private.is_admin() or private.can_upload_project(p_project)) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if not exists (
       select 1 from public.assets a join public.project_sites ps on ps.site_id = a.site_id
       where a.id = p_asset and ps.project_id = p_project and a.kind = 'wind_turbine') then
    raise exception 'asset_not_in_project' using errcode = '22023';
  end if;
  select * into v from public.inspections where project_id = p_project and asset_id = p_asset and kind = 'wind_blade';
  if not found then
    -- El id propuesto se ignora si ya lo usa otra fila
    insert into public.inspections (id, project_id, asset_id, kind, status)
    values (case when p_inspection is not null
                  and not exists (select 1 from public.inspections x where x.id = p_inspection)
                 then p_inspection else gen_random_uuid() end,
            p_project, p_asset, 'wind_blade', 'captured')
    on conflict (project_id, asset_id, kind) do nothing
    returning * into v;
    v_created := found;
    if not v_created then
      select * into v from public.inspections where project_id = p_project and asset_id = p_asset and kind = 'wind_blade';
    end if;
  end if;
  if v.upload_closed_at is not null then
    raise exception 'inspection_closed' using errcode = 'P0001';
  end if;
  if v.status = 'approved' then
    raise exception 'inspection_locked' using errcode = 'P0001';
  end if;
  if v.deleting_at is not null then
    raise exception 'inspection_deleting' using errcode = 'P0001';
  end if;
  return jsonb_build_object('id', v.id, 'status', v.status, 'created', v_created);
end $$;

create or replace function public.desktop_save_position(
  p_inspection uuid, p_lat double precision, p_lon double precision, p_source text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.desktop_writable_inspection(p_inspection);
  if p_source is null or p_source not in ('lrf_target', 'gps')
     or p_lat is null or p_lon is null or p_lat not between -90 and 90 or p_lon not between -180 and 180 then
    raise exception 'invalid_position' using errcode = '22023';
  end if;
  update public.inspections set asset_lat = p_lat, asset_lon = p_lon, asset_position_source = p_source
  where id = p_inspection;
end $$;

-- Cierra la carga si cada pala requerida tiene al menos una captura en cada cara
create or replace function public.desktop_close_inspection(p_inspection uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v public.inspections;
  v_missing jsonb;
  v_prev text := current_setting('nexus.upload_closure', true);
begin
  select * into v from public.inspections where id = p_inspection and kind = 'wind_blade';
  if not found or not (private.is_admin() or private.can_upload_project(v.project_id)) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v.upload_closed_at is not null then
    return jsonb_build_object('closed_at', v.upload_closed_at);
  end if;
  if v.status = 'approved' then
    raise exception 'inspection_locked' using errcode = 'P0001';
  end if;
  if v.deleting_at is not null then
    raise exception 'inspection_deleting' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(b.blade::text || '-' || f.face order by b.blade, f.ord), '[]'::jsonb) into v_missing
  from unnest(private.required_blades(v.project_id, v.asset_id)) as b(blade)
  cross join (values ('LE', 1), ('TE', 2), ('PS', 3), ('SS', 4)) as f(face, ord)
  where not exists (
    select 1 from public.blade_captures bc join public.captures c on c.id = bc.capture_id
    where c.inspection_id = v.id and bc.blade = b.blade and bc.face::text = f.face);
  if jsonb_array_length(v_missing) > 0 then
    raise exception 'inspection_incomplete' using errcode = 'P0001', detail = v_missing::text;
  end if;

  perform set_config('nexus.upload_closure', 'on', true);
  update public.inspections set upload_closed_at = now(), upload_closed_by = (select auth.uid())
  where id = v.id returning upload_closed_at into v.upload_closed_at;
  perform set_config('nexus.upload_closure', coalesce(v_prev, ''), true);
  return jsonb_build_object('closed_at', v.upload_closed_at);
end $$;

create or replace function public.reopen_inspection_upload(p_inspection uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v public.inspections;
  v_prev text := current_setting('nexus.upload_closure', true);
begin
  select * into v from public.inspections where id = p_inspection;
  if not found or not (private.is_admin() or private.can_write_project(v.project_id)) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v.deleting_at is not null then
    raise exception 'inspection_deleting' using errcode = 'P0001';
  end if;
  perform set_config('nexus.upload_closure', 'on', true);
  update public.inspections set upload_closed_at = null, upload_closed_by = null where id = v.id;
  perform set_config('nexus.upload_closure', coalesce(v_prev, ''), true);
end $$;

revoke execute on function
  private.desktop_writable_inspection(uuid),
  public.desktop_projects(), public.desktop_project_turbines(uuid), public.desktop_open_inspection(uuid, uuid, uuid),
  public.desktop_save_position(uuid, double precision, double precision, text), public.desktop_close_inspection(uuid),
  public.reopen_inspection_upload(uuid)
  from public, anon;
grant execute on function
  public.desktop_projects(), public.desktop_project_turbines(uuid), public.desktop_open_inspection(uuid, uuid, uuid),
  public.desktop_save_position(uuid, double precision, double precision, text), public.desktop_close_inspection(uuid),
  public.reopen_inspection_upload(uuid)
  to authenticated;
