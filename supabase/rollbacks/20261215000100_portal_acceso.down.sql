-- Revierte 20261215000100_portal_acceso.sql: restaura las definiciones vigentes antes de ella
-- (20261111000200, 20261115000100, 20261117000100, 20261211000200, 20261211000300, 20261213000100).
-- Se borran los registros de Lectores (asignaciones que la guardia restaurada no admitiría): el trigger de limpieza
-- restaurado solo atiende a pilotos, y un Lector cambiado después a piloto heredaría acceso de vuelo.
delete from public.project_assignments a
where not exists (select 1 from public.profiles p where p.id = a.user_id and p.platform_role in ('technician', 'service'))
  and not exists (
    select 1 from public.organization_members m
    join public.projects pj on pj.organization_id = m.organization_id
    where pj.id = a.project_id and m.user_id = a.user_id and m.role = 'client_pilot');

-- Limpieza de asignaciones solo para pilotos (20261211000200)
drop trigger if exists organization_members_drop_assignments on public.organization_members;
drop function if exists private.drop_member_assignments();
create or replace function private.drop_pilot_assignments() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role = 'client_pilot' and (tg_op = 'DELETE' or new.role <> 'client_pilot') then
    delete from public.project_assignments a
    using public.projects pj
    where pj.id = a.project_id and pj.organization_id = old.organization_id and a.user_id = old.user_id;
  end if;
  return null;
end $$;
create trigger organization_members_drop_pilot_assignments after update of role or delete on public.organization_members
  for each row execute function private.drop_pilot_assignments();

-- assignments_select (20261213000100)
drop policy if exists assignments_select on public.project_assignments;
create policy assignments_select on public.project_assignments for select to authenticated
  using (private.is_admin() or (user_id = (select auth.uid()) and (
    exists (select 1 from public.profiles pr where pr.id = project_assignments.user_id and pr.is_active
      and pr.platform_role in ('technician', 'service'))
    or exists (select 1 from public.profiles pr
      join public.organization_members m on m.user_id = pr.id
      where pr.id = project_assignments.user_id and pr.is_active and m.role = 'client_pilot'
        and m.organization_id = private.org_of_project(project_assignments.project_id)))));

-- guard_assignment (20261211000200)
create or replace function private.guard_assignment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.profiles p where p.id = new.user_id and p.platform_role in ('technician', 'service'))
     and not exists (
       select 1 from public.organization_members m
       join public.projects pj on pj.organization_id = m.organization_id
       where pj.id = new.project_id and m.user_id = new.user_id and m.role = 'client_pilot') then
    raise exception 'solo se asigna personal técnico o de servicio, o un piloto de la organización del proyecto' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- Parques, turbinas y especificaciones (20261111000200)
drop policy if exists sites_select on public.sites;
create policy sites_select on public.sites for select to authenticated using (private.can_read_org(organization_id));
drop policy if exists assets_select on public.assets;
create policy assets_select on public.assets for select to authenticated using (private.can_read_org(organization_id));
drop policy if exists specs_select on public.wind_turbine_specs;
create policy specs_select on public.wind_turbine_specs for select to authenticated
  using (exists (select 1 from public.assets a where a.id = asset_id and private.can_read_org(a.organization_id)));

-- ai_runs_select (20261211000300)
drop policy if exists ai_runs_select on public.ai_runs;
create policy ai_runs_select on public.ai_runs for select to authenticated
  using (exists (select 1 from public.captures c where c.id = capture_id
    and (private.is_admin() or private.is_assigned(c.project_id)
      or private.is_org_member(private.org_of_project(c.project_id)))));

-- comments_select / comments_update (20261211000200)
drop policy if exists comments_select on public.comments;
create policy comments_select on public.comments for select to authenticated
  using ((private.is_admin() or private.is_assigned(project_id) or private.is_org_member(private.org_of_project(project_id)))
    and not private.inspection_hidden(inspection_id)
    and (finding_id is null or exists (select 1 from public.findings f where f.id = finding_id)));
drop policy if exists comments_update on public.comments;
create policy comments_update on public.comments for update to authenticated
  using (author_id = (select auth.uid())
    and (private.is_admin() or private.is_assigned(project_id) or private.is_org_member(private.org_of_project(project_id)))
    and not private.inspection_is_deleting(inspection_id)
    and (finding_id is null or exists (select 1 from public.findings f where f.id = comments.finding_id)))
  with check (author_id = (select auth.uid())
    and (finding_id is null or exists (select 1 from public.findings f where f.id = comments.finding_id)));

-- mark_finding_reviewed (20261115000100, segunda definición)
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

-- can_comment_project (20261111000200)
create or replace function private.can_comment_project(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin() or exists (
    select 1 from public.project_assignments a
    join public.profiles pr on pr.id = a.user_id
    where a.project_id = p and a.user_id = (select auth.uid()) and pr.is_active
      and pr.platform_role = 'technician')
    or private.is_org_member(private.org_of_project(p), array['client_manager']::public.org_member_role[]);
$$;

-- can_see_finding (20261117000100)
create or replace function private.can_see_finding(p uuid, i uuid, s public.finding_status) returns boolean
language sql stable security definer set search_path = '' as $$
  select not private.inspection_hidden(i) and (
    ((private.is_staff() or private.is_assigned(p)) and private.can_read_project(p))
    or (s = 'confirmed'
        and private.is_org_member(private.org_of_project(p))
        and exists (select 1 from public.inspections n
          where n.id = i and n.project_id = p and n.status = 'approved')));
$$;

-- can_read_project / can_read_org (20261213000100)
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

drop function if exists private.client_reads_site(uuid);
drop function if exists private.is_crew_of_org(uuid);
drop function if exists private.is_client_reader(uuid);
