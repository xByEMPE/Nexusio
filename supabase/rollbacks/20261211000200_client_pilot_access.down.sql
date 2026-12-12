-- Revierte 20261211000200_client_pilot_access.sql: restaura las definiciones de 20261111000100/20261111000200.
-- Revertir antes 20261211000300 (política de ai_runs).
-- Se borran las membresías y asignaciones de pilotos que existan.
-- Se borran las membresías client_pilot: con is_org_member restaurado (roles null = cualquier rol) un piloto
-- leería todo lo de su organización, incluidos los daños confirmados.
delete from public.organization_members where role = 'client_pilot';

drop policy if exists comments_select on public.comments;
create policy comments_select on public.comments for select to authenticated
  using (private.can_read_project(project_id) and not private.inspection_hidden(inspection_id)
    and (finding_id is null or exists (select 1 from public.findings f where f.id = finding_id)));
drop policy if exists comments_update on public.comments;
create policy comments_update on public.comments for update to authenticated
  using (author_id = (select auth.uid()) and private.can_read_project(project_id)
    and not private.inspection_is_deleting(inspection_id)
    and (finding_id is null or exists (select 1 from public.findings f where f.id = comments.finding_id)))
  with check (author_id = (select auth.uid())
    and (finding_id is null or exists (select 1 from public.findings f where f.id = comments.finding_id)));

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
drop trigger if exists project_assignments_guard on public.project_assignments;
create trigger project_assignments_guard before insert or update of user_id on public.project_assignments
  for each row execute function private.guard_assignment();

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
