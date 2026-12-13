-- El Gerente que vuela (entrega 5): un Gerente (client_manager) con la marca flies cuenta como piloto del cliente.
-- Una sola definición de «quién vuela», private.is_client_flyer, sustituye cada uso vivo de role = 'client_pilot':
--   is_client_pilot_assigned (20261211000200), guard_assignment / assignments_select / drop_member_assignments
--   (20261215000100), client_pilots / admin_client_overview / portal_client_pilots (20261215000200).
-- pilot_profiles y app_log_flight no exigen client_pilot (RLS por usuario y can_fly_project): no cambian.
-- El acceso del Gerente al portal (is_client_reader, 20261215000100) no cambia: sus asignaciones como piloto no lo
-- vuelven Lector ni cambian lo que lee.

alter table public.organization_members add column flies boolean not null default false;
alter table public.organization_members add constraint organization_members_flies_manager
  check (not flies or role = 'client_manager');

-- Al cambiar de rol a uno que no es Gerente, la marca se apaga sola: un cambio de rol nunca viola el check.
-- Poner flies = true a quien no es Gerente (sin cambiar su rol) sí lo viola.
create or replace function private.clear_member_flies() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.flies := false;
  return new;
end $$;
revoke execute on function private.clear_member_flies() from public, anon;
create trigger organization_members_clear_flies before update of role on public.organization_members
  for each row when (new.role is distinct from old.role and new.role <> 'client_manager')
  execute function private.clear_member_flies();

-- Quién vuela por el cliente o: su piloto, o su Gerente con la marca flies
create or replace function private.is_client_flyer(o uuid, u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = o and m.user_id = u
      and (m.role = 'client_pilot' or (m.role = 'client_manager' and m.flies)));
$$;
revoke execute on function private.is_client_flyer(uuid, uuid) from public, anon;
grant execute on function private.is_client_flyer(uuid, uuid) to authenticated;

-- Antes (20261211000200): m.role = 'client_pilot'
create or replace function private.is_client_pilot_assigned(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.project_assignments a
    join public.projects pj on pj.id = a.project_id
    join public.profiles pr on pr.id = a.user_id
    where a.project_id = p and a.user_id = (select auth.uid()) and pr.is_active
      and private.is_client_flyer(pj.organization_id, a.user_id));
$$;

-- Antes (20261215000100): m.role = 'client_pilot'
create or replace function private.guard_assignment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.profiles p where p.id = new.user_id and p.platform_role in ('technician', 'service'))
     or exists (
       select 1 from public.projects pj
       where pj.id = new.project_id and private.is_client_flyer(pj.organization_id, new.user_id)) then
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

-- Antes (20261215000100): m.role in ('client_pilot', 'client_viewer')
drop policy assignments_select on public.project_assignments;
create policy assignments_select on public.project_assignments for select to authenticated
  using (private.is_admin() or (user_id = (select auth.uid()) and (
    exists (select 1 from public.profiles pr where pr.id = project_assignments.user_id and pr.is_active
      and pr.platform_role in ('technician', 'service'))
    or exists (select 1 from public.profiles pr
      where pr.id = project_assignments.user_id and pr.is_active
        and (private.is_client_flyer(private.org_of_project(project_assignments.project_id), pr.id)
          or exists (select 1 from public.organization_members m
            where m.user_id = pr.id and m.role = 'client_viewer'
              and m.organization_id = private.org_of_project(project_assignments.project_id)))))));

-- Limpieza (antes: 20261215000100). Además del piloto y el Lector, el Gerente que vuela: al cambiar de rol, salir
-- de la organización o perder la marca flies se borran sus asignaciones en proyectos de ese cliente.
create or replace function private.drop_member_assignments() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (old.role in ('client_pilot', 'client_viewer') or (old.role = 'client_manager' and old.flies))
     and (tg_op = 'DELETE' or new.role <> old.role or (old.flies and not new.flies)) then
    delete from public.project_assignments a
    using public.projects pj
    where pj.id = a.project_id and pj.organization_id = old.organization_id and a.user_id = old.user_id;
  end if;
  return null;
end $$;
drop trigger organization_members_drop_assignments on public.organization_members;
create trigger organization_members_drop_assignments after update of role, flies or delete on public.organization_members
  for each row execute function private.drop_member_assignments();

-- Personal del cliente (antes: 20261215000200): quienes vuelan, con is_manager para el Gerente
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

-- Antes (20261215000200): totals.pilots contaba solo client_pilot
create or replace function public.admin_client_overview(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_mode public.client_service_mode; v_credits jsonb;
begin
  if not private.is_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  select o.service_mode into v_mode from public.organizations o where o.id = p_org;
  if not found then raise exception 'organization_not_found' using errcode = 'P0002'; end if;
  v_credits := private.client_credits(p_org);
  return jsonb_build_object(
    'service_mode', v_mode,
    'projects', v_credits -> 'projects',
    'totals', jsonb_build_object(
      'available_active', v_credits -> 'available_active',
      'active_controllers', (select count(*)::int from public.license_controllers c
        join public.licenses l on l.id = c.license_id join public.projects pj on pj.id = l.project_id
        where pj.organization_id = p_org and c.revoked_at is null),
      'pilots', (select count(*)::int from public.organization_members m
        where m.organization_id = p_org and private.is_client_flyer(p_org, m.user_id)),
      'client_flight_seconds', (select coalesce(sum(f.seconds), 0)::bigint from public.pilot_flight_logs f
        join public.projects pj on pj.id = f.project_id where pj.organization_id = p_org)));
end $$;

-- Antes (20261215000200): sin is_manager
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
