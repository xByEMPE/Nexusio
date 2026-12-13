-- Catálogo de parques (entrega 5): los parques de la organización catálogo (slug fijo «nexus-01») se ligan a
-- proyectos de cualquier cliente, sin copia. La regla de inspecciones y la lectura del personal técnico o de
-- servicio pasan de «organización del proyecto» a «parques ligados al proyecto».
-- Definiciones que se sustituyen:
--   guard_project_site (20261111000200), guard_inspection (20261122000100),
--   sites_select / assets_select / specs_select (20261215000100).
-- is_crew_of_org se conserva: can_read_org la sigue usando (nombre del cliente en organizations).

-- Organización catálogo: el slug queda fijo aquí (el web lo lee de CATALOG_ORG_SLUG, por defecto el mismo)
create or replace function private.catalog_org_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select o.id from public.organizations o where o.slug = 'nexus-01';
$$;

-- Personal técnico o de servicio activo, asignado a un proyecto que tiene ligado el parque
create or replace function private.is_crew_of_site(s uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.project_sites ps
    where ps.site_id = s and private.is_assigned(ps.project_id));
$$;

revoke execute on function private.catalog_org_id(), private.is_crew_of_site(uuid) from public, anon;
grant execute on function private.is_crew_of_site(uuid) to authenticated;

-- Antes (20261111000200): solo parques de la organización del proyecto
create or replace function private.guard_project_site() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.sites s join public.projects pj on pj.id = new.project_id
    where s.id = new.site_id
      and (s.organization_id = private.catalog_org_id() or s.organization_id = pj.organization_id)) then
    raise exception 'el parque debe ser del catálogo o de la organización del proyecto' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- Antes (20261122000100): el activo debía ser de la organización del proyecto, en cada INSERT y UPDATE.
-- Ahora debe estar en un parque ligado al proyecto, y solo se comprueba al insertar o al cambiar asset_id:
-- desligar un parque no deja sus inspecciones viejas sin poder editarse, aprobarse ni purgarse.
create or replace function private.guard_inspection() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (tg_op = 'INSERT' or new.asset_id is distinct from old.asset_id) and not exists (
    select 1 from public.assets a join public.project_sites ps on ps.site_id = a.site_id
    where a.id = new.asset_id and ps.project_id = new.project_id) then
    raise exception 'el activo debe estar en un parque ligado al proyecto' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' and new.project_id is distinct from old.project_id then
    raise exception 'una inspección no cambia de proyecto' using errcode = 'P0001';
  end if;
  -- Entrar o salir de approved es solo del admin (procesos sin sesión, p. ej. SQL directo, quedan fuera)
  if (tg_op = 'INSERT' and new.status = 'approved')
     or (tg_op = 'UPDATE' and (new.status = 'approved') is distinct from (old.status = 'approved')) then
    if (select auth.uid()) is not null and not private.is_admin() then
      raise exception 'solo un admin aprueba o desaprueba una inspección' using errcode = 'P0001';
    end if;
    if new.status = 'approved' then
      new.approved_at := now();
      new.approved_by := (select auth.uid());
    else
      new.approved_at := null;
      new.approved_by := null;
    end if;
  elsif tg_op = 'INSERT' then
    new.approved_at := null;
    new.approved_by := null;
  else
    new.approved_at := old.approved_at;
    new.approved_by := case
      when current_setting('nexus.purge', true) = 'on' and new.approved_by is null then null
      else old.approved_by end;
  end if;
  return new;
end $$;

-- Parques, turbinas y especificaciones. Antes (20261215000100) el personal leía todo el cliente con
-- is_crew_of_org(organization_id); ahora lee los parques ligados a sus proyectos, sus turbinas y specs, y las
-- turbinas que referencia una inspección de sus proyectos (como el cliente desde la 4b). Ramas de admin y de
-- cliente sin cambio.
drop policy sites_select on public.sites;
create policy sites_select on public.sites for select to authenticated
  using (private.is_admin() or private.is_crew_of_site(id) or private.client_reads_site(id));
drop policy assets_select on public.assets;
create policy assets_select on public.assets for select to authenticated
  using (private.is_admin()
    or (site_id is not null and (private.is_crew_of_site(site_id) or private.client_reads_site(site_id)))
    or exists (select 1 from public.inspections i
      where i.asset_id = assets.id and (private.is_assigned(i.project_id) or private.is_client_reader(i.project_id))));
drop policy specs_select on public.wind_turbine_specs;
create policy specs_select on public.wind_turbine_specs for select to authenticated
  using (exists (select 1 from public.assets a where a.id = asset_id
    and (private.is_admin()
      or (a.site_id is not null and (private.is_crew_of_site(a.site_id) or private.client_reads_site(a.site_id)))
      or exists (select 1 from public.inspections i
        where i.asset_id = a.id and (private.is_assigned(i.project_id) or private.is_client_reader(i.project_id))))));
