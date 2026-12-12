-- Revierte 20261213000100_app_flight_rpc.sql. Borra perfiles de piloto y su tiempo de vuelo.
-- Restaura can_read_project / can_read_org / assignments_select de 20261211000200 (con rama de piloto).
drop function if exists public.app_log_flight(jsonb);
drop function if exists public.app_my_pilot_profile();
drop function if exists public.app_turbine_wtgm(uuid);
drop function if exists public.app_project_wtgm(uuid);
drop function if exists public.app_project_turbines(uuid);
drop function if exists public.app_flight_projects();

drop table if exists public.pilot_flight_logs;
drop table if exists public.pilot_profiles;

alter table public.licenses alter column lease_size set default 5;

create or replace function private.can_read_project(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin() or private.is_assigned(p)
    or private.is_org_member(private.org_of_project(p))
    or private.is_client_pilot_assigned(p);
$$;

create or replace function private.can_read_org(o uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin() or private.is_org_member(o) or exists (
    select 1 from public.project_assignments a
    join public.projects pj on pj.id = a.project_id
    join public.profiles pr on pr.id = a.user_id
    where a.user_id = (select auth.uid()) and pr.is_active
      and pr.platform_role in ('technician', 'service') and pj.organization_id = o)
  or exists (
    select 1 from public.project_assignments a
    join public.projects pj on pj.id = a.project_id
    join public.profiles pr on pr.id = a.user_id
    join public.organization_members m on m.organization_id = pj.organization_id and m.user_id = a.user_id
    where a.user_id = (select auth.uid()) and pr.is_active
      and m.role = 'client_pilot' and pj.organization_id = o);
$$;

drop policy if exists assignments_select on public.project_assignments;
create policy assignments_select on public.project_assignments for select to authenticated
  using (private.is_admin() or (user_id = (select auth.uid()) and (
    exists (select 1 from public.profiles pr where pr.id = project_assignments.user_id and pr.is_active
      and pr.platform_role in ('technician', 'service'))
    or exists (select 1 from public.profiles pr
      join public.organization_members m on m.user_id = pr.id
      where pr.id = project_assignments.user_id and pr.is_active and m.role = 'client_pilot'
        and m.organization_id = (select pj.organization_id from public.projects pj
          where pj.id = project_assignments.project_id)))));
