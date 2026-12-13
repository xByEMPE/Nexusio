-- Carga de pilotos con el importador (§5.1, §5.2, §5.4): reglas de quién carga, cierre de carga por inspección
-- y palas requeridas por turbina. Las RPC desktop_* y Storage se apoyan en estas piezas (migraciones siguientes).

-- ---- Cierre de carga ------------------------------------------------------------------------------------------
alter table public.inspections
  add column upload_closed_at timestamptz,
  add column upload_closed_by uuid references public.profiles (id) on delete set null;

-- Solo se escribe con la ventana de sesión nexus.upload_closure = 'on' (la abren las RPC definer, que cambian
-- current_user; por eso no se mira current_user). Un update directo del personal (tiene política) se rechaza.
create or replace function private.guard_upload_closure() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('nexus.upload_closure', true), '') = 'on' then
    return new;
  end if;
  if (tg_op = 'INSERT' and (new.upload_closed_at is not null or new.upload_closed_by is not null))
     or (tg_op = 'UPDATE' and (new.upload_closed_at is distinct from old.upload_closed_at
                               or (new.upload_closed_by is distinct from old.upload_closed_by
                                   -- on delete set null de la FK (borrar al usuario): upload_closed_at no cambia
                                   and new.upload_closed_by is not null))) then
    raise exception 'upload_closure_protected' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke execute on function private.guard_upload_closure() from public, anon;

-- Las inspecciones de palas que ya traen datos quedan cerradas: NEXUS las reabre si hay que volver a cargar.
-- «Ya traen datos» = tienen capturas o ya pasaron a processing / in_review / approved. Las vacías en 'pending'
-- (creadas con «Nueva inspección») o en 'captured' siguen abiertas para que el piloto cargue.
-- Es una función (sin permisos para nadie) para poder probar la regla en pgTAP; abre la ventana del guard.
create or replace function private.backfill_upload_closure() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  perform set_config('nexus.upload_closure', 'on', true);
  update public.inspections i set upload_closed_at = now(), upload_closed_by = null
  where i.kind = 'wind_blade' and i.upload_closed_at is null
    and (i.status in ('processing', 'in_review', 'approved')
         or exists (select 1 from public.captures c where c.inspection_id = i.id));
  get diagnostics v_count = row_count;
  perform set_config('nexus.upload_closure', 'off', true);
  return v_count;
end $$;
revoke execute on function private.backfill_upload_closure() from public, anon, authenticated;

select private.backfill_upload_closure();

create trigger inspections_upload_closure_guard before insert or update on public.inspections
  for each row execute function private.guard_upload_closure();

create or replace function private.inspection_upload_closed(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select n.upload_closed_at is not null from public.inspections n where n.id = p_id), false);
$$;

-- ---- Reglas de quién carga ------------------------------------------------------------------------------------
-- Piloto del cliente (o Gerente que vuela) asignado, con licencia B activa o terminada en el proyecto
create or replace function private.can_pilot_upload(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_client_pilot_assigned(p) and exists (
    select 1 from public.licenses l
    where l.project_id = p and l.package = 'b_integral' and l.status in ('active', 'finished'));
$$;

-- Quién puede cargar en el proyecto: el personal (admin, técnico o servicio asignado) sin licencia, o el piloto
create or replace function private.can_upload_project(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.can_write_project(p) or private.can_pilot_upload(p);
$$;

-- ---- Palas requeridas por turbina -----------------------------------------------------------------------------
create table public.project_turbine_blades (
  project_id uuid not null references public.projects (id) on delete cascade,
  asset_id uuid not null references public.assets (id) on delete cascade,
  blades public.blade_position[] not null check (cardinality(blades) between 1 and 3),
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (project_id, asset_id)
);
alter table public.project_turbine_blades enable row level security;
create policy project_turbine_blades_select on public.project_turbine_blades for select to authenticated
  using (private.can_write_project(project_id));
-- Sin políticas de escritura: solo la escribe set_turbine_required_blades.

create or replace function private.required_blades(p_project uuid, p_asset uuid) returns public.blade_position[]
language sql stable security definer set search_path = '' as $$
  select coalesce((select t.blades from public.project_turbine_blades t
    where t.project_id = p_project and t.asset_id = p_asset), '{A,B,C}'::public.blade_position[]);
$$;

create or replace function public.set_turbine_required_blades(p_project uuid, p_asset uuid, p_blades text[])
returns void language plpgsql security definer set search_path = '' as $$
declare v_blades public.blade_position[];
begin
  if not (private.is_admin() or private.can_write_project(p_project)) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if not exists (
       select 1 from public.assets a join public.project_sites ps on ps.site_id = a.site_id
       where a.id = p_asset and ps.project_id = p_project) then
    raise exception 'asset_not_in_project' using errcode = '22023';
  end if;
  if p_blades is null or cardinality(p_blades) not between 1 and 3
     or exists (select 1 from unnest(p_blades) b where b is null or b not in ('A', 'B', 'C'))
     or (select count(distinct b) from unnest(p_blades) b) <> cardinality(p_blades) then
    raise exception 'invalid_blades' using errcode = '22023';
  end if;
  select array_agg(b::public.blade_position order by b) into v_blades from unnest(p_blades) b;
  if v_blades = '{A,B,C}'::public.blade_position[] then
    delete from public.project_turbine_blades where project_id = p_project and asset_id = p_asset;
  else
    insert into public.project_turbine_blades (project_id, asset_id, blades, updated_by)
    values (p_project, p_asset, v_blades, (select auth.uid()))
    on conflict (project_id, asset_id) do update
      set blades = excluded.blades, updated_by = excluded.updated_by, updated_at = now();
  end if;
end $$;

revoke execute on function
  private.can_pilot_upload(uuid), private.can_upload_project(uuid), private.inspection_upload_closed(uuid),
  private.required_blades(uuid, uuid), public.set_turbine_required_blades(uuid, uuid, text[])
  from public, anon;
grant execute on function
  private.can_pilot_upload(uuid), private.can_upload_project(uuid), private.inspection_upload_closed(uuid),
  private.required_blades(uuid, uuid), public.set_turbine_required_blades(uuid, uuid, text[])
  to authenticated;
