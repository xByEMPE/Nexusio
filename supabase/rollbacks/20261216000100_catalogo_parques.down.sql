-- Revierte 20261216000100_catalogo_parques.sql: restaura las definiciones vigentes antes de ella
-- (guard_project_site de 20261111000200, guard_inspection de 20261122000100, sites_select / assets_select /
-- specs_select de 20261215000100) y borra las funciones nuevas.
-- Las filas ya creadas con parques del catálogo en proyectos de otro cliente (project_sites, inspections) no se
-- borran: las guardias restauradas solo actúan en escrituras nuevas, y un UPDATE de esas inspecciones volvería a
-- exigir que el activo sea de la organización del proyecto.

-- Parques, turbinas y especificaciones (20261215000100)
drop policy if exists sites_select on public.sites;
create policy sites_select on public.sites for select to authenticated
  using (private.is_admin() or private.is_crew_of_org(organization_id) or private.client_reads_site(id));
drop policy if exists assets_select on public.assets;
create policy assets_select on public.assets for select to authenticated
  using (private.is_admin() or private.is_crew_of_org(organization_id)
    or (site_id is not null and private.client_reads_site(site_id))
    or exists (select 1 from public.inspections i
      where i.asset_id = assets.id and private.is_client_reader(i.project_id)));
drop policy if exists specs_select on public.wind_turbine_specs;
create policy specs_select on public.wind_turbine_specs for select to authenticated
  using (exists (select 1 from public.assets a where a.id = asset_id
    and (private.is_admin() or private.is_crew_of_org(a.organization_id)
      or (a.site_id is not null and private.client_reads_site(a.site_id))
      or exists (select 1 from public.inspections i
        where i.asset_id = a.id and private.is_client_reader(i.project_id)))));

-- guard_inspection (20261122000100)
create or replace function private.guard_inspection() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.assets a join public.projects pj on pj.organization_id = a.organization_id
    where a.id = new.asset_id and pj.id = new.project_id) then
    raise exception 'el activo debe pertenecer a la organización del proyecto' using errcode = 'P0001';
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

-- guard_project_site (20261111000200)
create or replace function private.guard_project_site() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.sites s join public.projects pj on pj.organization_id = s.organization_id
    where s.id = new.site_id and pj.id = new.project_id) then
    raise exception 'el sitio debe pertenecer a la organización del proyecto' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop function if exists private.is_crew_of_site(uuid);
drop function if exists private.catalog_org_id();
