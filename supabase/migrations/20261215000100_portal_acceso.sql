-- Portal (4b): el Lector (client_viewer) solo lee los proyectos donde el dueño lo registra (project_assignments)
-- y un cliente «solo apps» (organizations.service_mode = 'app_only') no lee proyectos ni resultados.
-- Toda regla de cliente a nivel de proyecto pasa de is_org_member(org_of_project(p)) a is_client_reader(p).
-- Usos vigentes de la regla anterior que se sustituyen aquí:
--   can_read_project (20261213000100), can_see_finding (20261117000100), can_comment_project (20261111000200),
--   mark_finding_reviewed (20261115000100), comments_select / comments_update (20261211000200),
--   ai_runs_select (20261211000300), sites_select / assets_select / specs_select vía can_read_org (20261111000200).
-- can_read_org sigue a nivel cliente (tabla organizations: nombre del cliente), mismo resultado que hoy.

-- Gerente del cliente, o Lector registrado en el proyecto; usuario activo y cliente «app + plataforma»
create or replace function private.is_client_reader(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_active_user() and exists (
    select 1 from public.projects pj
    join public.organizations o on o.id = pj.organization_id
    where pj.id = p and o.service_mode = 'full_platform'
      and (private.is_org_member(o.id, array['client_manager']::public.org_member_role[])
        or (private.is_org_member(o.id, array['client_viewer']::public.org_member_role[])
          and exists (select 1 from public.project_assignments a
            where a.project_id = p and a.user_id = (select auth.uid())))));
$$;

-- Personal técnico o de servicio asignado a un proyecto de la organización: rama de asignación que tiene
-- can_read_org en 20261213000100 (la rama de piloto se quitó ahí: el piloto usa solo las RPC de la app).
create or replace function private.is_crew_of_org(o uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.project_assignments a
    join public.projects pj on pj.id = a.project_id
    join public.profiles pr on pr.id = a.user_id
    where a.user_id = (select auth.uid()) and pr.is_active
      and pr.platform_role in ('technician', 'service') and pj.organization_id = o);
$$;

-- Parque ligado a un proyecto que el cliente lee
create or replace function private.client_reads_site(s uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.project_sites ps
    where ps.site_id = s and private.is_client_reader(ps.project_id));
$$;

revoke execute on function private.is_client_reader(uuid), private.is_crew_of_org(uuid), private.client_reads_site(uuid)
  from public, anon;
grant execute on function private.is_client_reader(uuid), private.is_crew_of_org(uuid), private.client_reads_site(uuid)
  to authenticated;

-- Mismo resultado que 20261213000100
create or replace function private.can_read_org(o uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin() or private.is_org_member(o) or private.is_crew_of_org(o);
$$;

-- Antes (20261213000100): ... or private.is_org_member(private.org_of_project(p))
create or replace function private.can_read_project(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin() or private.is_assigned(p)
    or private.is_client_reader(p);
$$;

-- Antes (20261117000100): rama de cliente con is_org_member(org_of_project(p))
create or replace function private.can_see_finding(p uuid, i uuid, s public.finding_status) returns boolean
language sql stable security definer set search_path = '' as $$
  select not private.inspection_hidden(i) and (
    ((private.is_staff() or private.is_assigned(p)) and private.can_read_project(p))
    or (s = 'confirmed'
        and private.is_client_reader(p)
        and exists (select 1 from public.inspections n
          where n.id = i and n.project_id = p and n.status = 'approved')));
$$;

-- Antes (20261111000200): el Gerente comentaba en cualquier proyecto de su organización
create or replace function private.can_comment_project(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin() or exists (
    select 1 from public.project_assignments a
    join public.profiles pr on pr.id = a.user_id
    where a.project_id = p and a.user_id = (select auth.uid()) and pr.is_active
      and pr.platform_role = 'technician')
    or (private.is_org_member(private.org_of_project(p), array['client_manager']::public.org_member_role[])
      and private.is_client_reader(p));
$$;

-- Antes (20261115000100, segunda definición): sin is_client_reader
create or replace function public.mark_finding_reviewed(p_finding_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_project uuid;
  v_inspection uuid;
  v_status public.finding_status;
  v_prev text := current_setting('nexus.review', true);
begin
  select project_id, inspection_id, status into v_project, v_inspection, v_status
  from public.findings where id = p_finding_id;
  if v_project is null
     or not private.is_org_member(private.org_of_project(v_project), array['client_manager']::public.org_member_role[])
     or not private.is_client_reader(v_project)
     or not private.can_see_finding(v_project, v_inspection, v_status) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  perform set_config('nexus.review', 'on', true);
  update public.findings
    set client_reviewed_at = now(), client_reviewed_by = (select auth.uid())
    where id = p_finding_id;
  perform set_config('nexus.review', coalesce(v_prev, ''), true);
end $$;
revoke execute on function public.mark_finding_reviewed(uuid) from public, anon;
grant execute on function public.mark_finding_reviewed(uuid) to authenticated;

-- Comentarios (antes: 20261211000200) y conteo de IA (antes: 20261211000300)
drop policy comments_select on public.comments;
create policy comments_select on public.comments for select to authenticated
  using ((private.is_admin() or private.is_assigned(project_id) or private.is_client_reader(project_id))
    and not private.inspection_hidden(inspection_id)
    and (finding_id is null or exists (select 1 from public.findings f where f.id = finding_id)));
drop policy comments_update on public.comments;
create policy comments_update on public.comments for update to authenticated
  using (author_id = (select auth.uid())
    and (private.is_admin() or private.is_assigned(project_id) or private.is_client_reader(project_id))
    and not private.inspection_is_deleting(inspection_id)
    and (finding_id is null or exists (select 1 from public.findings f where f.id = comments.finding_id)))
  with check (author_id = (select auth.uid())
    and (finding_id is null or exists (select 1 from public.findings f where f.id = comments.finding_id)));

drop policy ai_runs_select on public.ai_runs;
create policy ai_runs_select on public.ai_runs for select to authenticated
  using (exists (select 1 from public.captures c where c.id = capture_id
    and (private.is_admin() or private.is_assigned(c.project_id)
      or private.is_client_reader(c.project_id))));

-- Parques, turbinas y especificaciones (antes: can_read_org, 20261111000200). Admin y personal asignado
-- conservan todo el cliente; Gerente y Lector solo los parques ligados a proyectos que leen, y además las
-- turbinas (y sus especificaciones) que una inspección de un proyecto que leen referencia, aunque su parque
-- ya no esté ligado al proyecto.
drop policy sites_select on public.sites;
create policy sites_select on public.sites for select to authenticated
  using (private.is_admin() or private.is_crew_of_org(organization_id) or private.client_reads_site(id));
drop policy assets_select on public.assets;
create policy assets_select on public.assets for select to authenticated
  using (private.is_admin() or private.is_crew_of_org(organization_id)
    or (site_id is not null and private.client_reads_site(site_id))
    or exists (select 1 from public.inspections i
      where i.asset_id = assets.id and private.is_client_reader(i.project_id)));
drop policy specs_select on public.wind_turbine_specs;
create policy specs_select on public.wind_turbine_specs for select to authenticated
  using (exists (select 1 from public.assets a where a.id = asset_id
    and (private.is_admin() or private.is_crew_of_org(a.organization_id)
      or (a.site_id is not null and private.client_reads_site(a.site_id))
      or exists (select 1 from public.inspections i
        where i.asset_id = a.id and private.is_client_reader(i.project_id)))));

-- Asignaciones: también el Lector del cliente del proyecto, si el cliente es «app + plataforma»
-- (antes: 20261211000200)
create or replace function private.guard_assignment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.profiles p where p.id = new.user_id and p.platform_role in ('technician', 'service'))
     or exists (
       select 1 from public.organization_members m
       join public.projects pj on pj.organization_id = m.organization_id
       where pj.id = new.project_id and m.user_id = new.user_id and m.role = 'client_pilot') then
    return new;
  end if;
  if exists (
       select 1 from public.organization_members m
       join public.projects pj on pj.organization_id = m.organization_id
       where pj.id = new.project_id and m.user_id = new.user_id and m.role = 'client_viewer') then
    if exists (
         select 1 from public.projects pj join public.organizations o on o.id = pj.organization_id
         where pj.id = new.project_id and o.service_mode = 'full_platform') then
      return new;
    end if;
    raise exception 'el cliente es solo apps: no admite lectores' using errcode = 'P0001';
  end if;
  raise exception 'solo se asigna personal técnico o de servicio, o un piloto o lector del cliente del proyecto'
    using errcode = 'P0001';
end $$;

-- El Lector lee sus propias asignaciones, como el piloto (antes: 20261213000100)
drop policy assignments_select on public.project_assignments;
create policy assignments_select on public.project_assignments for select to authenticated
  using (private.is_admin() or (user_id = (select auth.uid()) and (
    exists (select 1 from public.profiles pr where pr.id = project_assignments.user_id and pr.is_active
      and pr.platform_role in ('technician', 'service'))
    or exists (select 1 from public.profiles pr
      join public.organization_members m on m.user_id = pr.id
      where pr.id = project_assignments.user_id and pr.is_active and m.role in ('client_pilot', 'client_viewer')
        and m.organization_id = private.org_of_project(project_assignments.project_id)))));

-- Limpieza: al dejar de ser piloto o Lector de un cliente (cambio de rol o salida) se borran sus asignaciones
-- en proyectos de ese cliente (sustituye a drop_pilot_assignments, 20261211000200)
drop trigger organization_members_drop_pilot_assignments on public.organization_members;
drop function private.drop_pilot_assignments();
create or replace function private.drop_member_assignments() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role in ('client_pilot', 'client_viewer') and (tg_op = 'DELETE' or new.role <> old.role) then
    delete from public.project_assignments a
    using public.projects pj
    where pj.id = a.project_id and pj.organization_id = old.organization_id and a.user_id = old.user_id;
  end if;
  return null;
end $$;
create trigger organization_members_drop_assignments after update of role or delete on public.organization_members
  for each row execute function private.drop_member_assignments();
