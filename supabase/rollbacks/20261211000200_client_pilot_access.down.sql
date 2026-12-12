-- Revierte 20261211000200_client_pilot_access.sql: restaura las definiciones de 20261111000100/20261111000200.
-- Las asignaciones de pilotos que existan se borran (la política anterior no las deja ver ni el guardia las admite).
drop trigger if exists organization_members_drop_pilot_assignments on public.organization_members;
drop function if exists private.drop_pilot_assignments();

delete from public.project_assignments a
using public.profiles pr
where pr.id = a.user_id and (pr.platform_role is null or pr.platform_role not in ('technician', 'service'));

drop policy if exists assignments_select on public.project_assignments;
create policy assignments_select on public.project_assignments for select to authenticated
  using (private.is_admin() or (user_id = (select auth.uid()) and exists (
    select 1 from public.profiles pr where pr.id = user_id and pr.is_active
      and pr.platform_role in ('technician', 'service'))));

create or replace function private.guard_assignment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.profiles p where p.id = new.user_id and p.platform_role in ('technician', 'service')) then
    raise exception 'solo se asigna personal técnico o de servicio' using errcode = 'P0001';
  end if;
  return new;
end $$;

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

drop function if exists private.is_client_pilot_assigned(uuid);

create or replace function private.is_org_member(o uuid, roles public.org_member_role[] default null) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.organization_members m
    join public.profiles p on p.id = m.user_id
    where m.organization_id = o and m.user_id = (select auth.uid()) and p.is_active
      and (roles is null or m.role = any (roles)));
$$;
