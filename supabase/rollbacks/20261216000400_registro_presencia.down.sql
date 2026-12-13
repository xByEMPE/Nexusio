-- Revierte 20261216000400_registro_presencia.sql: restaura change_log_select (20261122000100) y
-- private.client_pilots / portal_client_pilots (20261216000300) exactos, y quita app_report_presence y
-- pilot_app_presence.

drop policy change_log_select on public.change_log;
create policy change_log_select on public.change_log for select to authenticated
  using (
    (select private.is_admin())
    or (project_id is not null
        and table_name <> 'project_assignments'
        and private.is_staff()
        and private.can_read_project(project_id))
  );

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
        where a.user_id = pr.id and pj.organization_id = p_org), '[]'::jsonb)
    ) order by pr.email, pr.id)
    from public.organization_members m
    join public.profiles pr on pr.id = m.user_id
    left join public.pilot_profiles pp on pp.user_id = pr.id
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
      'flight_seconds', p -> 'flight_seconds', 'projects', p -> 'projects') order by t.ord)
    from jsonb_array_elements(private.client_pilots(p_org)) with ordinality t(p, ord)), '[]'::jsonb);
end $$;

drop function public.app_report_presence(int, text, text);
drop table public.pilot_app_presence;
