-- Panel de clientes: tipo de contrato del cliente y RPC de admin para licencias, personal y equipos.
-- Todas exigen admin. Las que mueven controles siguen R10: primero la fila de la licencia, luego el control.

create type public.client_service_mode as enum ('app_only', 'full_platform');

-- Lo edita solo el admin: la política organizations_update (20261111000100) ya exige private.is_admin()
alter table public.organizations
  add column service_mode public.client_service_mode not null default 'full_platform';

-- El cambio de tipo de contrato queda en el Registro de cambios (antes solo se auditaban name y slug)
drop trigger organizations_audit on public.organizations;
create trigger organizations_audit after insert or update or delete on public.organizations
  for each row execute function private.audit_change('name', 'slug', 'service_mode');

-- Saldo de la licencia de un proyecto. Sin licencia: todo en 0 y license null.
create or replace function public.admin_license_overview(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_lic public.licenses;
begin
  if not private.is_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  select * into v_lic from public.licenses where project_id = p_project;
  if not found then
    return jsonb_build_object('license', null, 'contracted', 0, 'confirmed', 0, 'in_progress', 0,
      'in_open_leases', 0, 'forfeited_pending', 0, 'overage', 0, 'available', 0);
  end if;
  return jsonb_build_object(
    'license', jsonb_build_object('id', v_lic.id, 'package', v_lic.package, 'machines_total', v_lic.machines_total,
      'max_controllers', v_lic.max_controllers, 'lease_size', v_lic.lease_size, 'status', v_lic.status),
    'contracted', v_lic.machines_total,
    'confirmed', (select count(*)::int from public.license_usages u where u.license_id = v_lic.id and u.state = 'confirmed'),
    'in_progress', (select count(*)::int from public.license_usages u
      where u.license_id = v_lic.id and u.state in ('reserved', 'completed')),
    'in_open_leases', coalesce((select sum(greatest(0, x.permits - private.lease_consumed(x.id) - x.returned))::int
      from public.license_leases x where x.license_id = v_lic.id and x.status = 'open'), 0),
    'forfeited_pending', coalesce((select sum(greatest(0, x.permits - private.lease_consumed(x.id) - x.returned))::int
      from public.license_leases x where x.license_id = v_lic.id and x.status = 'forfeited'), 0),
    'overage', (select count(*)::int from public.license_usages u where u.license_id = v_lic.id and u.overage),
    'available', private.license_available(v_lic.id));
end $$;

-- Resumen del cliente: tipo de contrato, proyectos (más nuevos primero) y totales
create or replace function public.admin_client_overview(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_mode public.client_service_mode;
begin
  if not private.is_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  select o.service_mode into v_mode from public.organizations o where o.id = p_org;
  if not found then raise exception 'organization_not_found' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'service_mode', v_mode,
    'projects', coalesce((select jsonb_agg(jsonb_build_object(
        'project_id', pj.id,
        'name', pj.name,
        'license', case when l.id is null then null
          else jsonb_build_object('package', l.package, 'status', l.status) end,
        'contracted', coalesce(l.machines_total, 0),
        'confirmed', case when l.id is null then 0 else (select count(*)::int from public.license_usages u
          where u.license_id = l.id and u.state = 'confirmed') end,
        'available', case when l.id is null then 0 else private.license_available(l.id) end
      ) order by pj.created_at desc, pj.id)
      from public.projects pj
      left join public.licenses l on l.project_id = pj.id
      where pj.organization_id = p_org), '[]'::jsonb),
    'totals', jsonb_build_object(
      'available_active', coalesce((select sum(private.license_available(l.id))::int
        from public.licenses l join public.projects pj on pj.id = l.project_id
        where pj.organization_id = p_org and l.status = 'active'), 0),
      'active_controllers', (select count(*)::int from public.license_controllers c
        join public.licenses l on l.id = c.license_id join public.projects pj on pj.id = l.project_id
        where pj.organization_id = p_org and c.revoked_at is null),
      'pilots', (select count(*)::int from public.organization_members m
        where m.organization_id = p_org and m.role = 'client_pilot'),
      'client_flight_seconds', (select coalesce(sum(f.seconds), 0)::bigint from public.pilot_flight_logs f
        join public.projects pj on pj.id = f.project_id where pj.organization_id = p_org)));
end $$;

-- Pilotos del cliente. flight_seconds suma todo su tiempo; projects solo los de este cliente asignados a él.
create or replace function public.admin_client_pilots(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'user_id', pr.id,
      'full_name', pr.full_name,
      'email', pr.email,
      'is_active', pr.is_active,
      'license_number', pp.license_number,
      'flight_seconds', (select coalesce(sum(f.seconds), 0)::bigint from public.pilot_flight_logs f where f.user_id = pr.id),
      'projects', coalesce((select jsonb_agg(jsonb_build_object('id', pj.id, 'name', pj.name) order by pj.name, pj.id)
        from public.project_assignments a join public.projects pj on pj.id = a.project_id
        where a.user_id = pr.id and pj.organization_id = p_org), '[]'::jsonb)
    ) order by pr.email, pr.id)
    from public.organization_members m
    join public.profiles pr on pr.id = m.user_id
    left join public.pilot_profiles pp on pp.user_id = pr.id
    where m.organization_id = p_org and m.role = 'client_pilot'), '[]'::jsonb);
end $$;

-- Equipos del cliente: controles de sus licencias y drones vistos en usos y registros de vuelo de sus proyectos
create or replace function public.admin_client_equipment(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  return jsonb_build_object(
    'controllers', coalesce((select jsonb_agg(jsonb_build_object(
        'id', c.id, 'rc_serial', c.rc_serial, 'label', c.label, 'license_id', c.license_id,
        'project_id', pj.id, 'project_name', pj.name,
        'activated_at', c.activated_at, 'last_seen_at', c.last_seen_at, 'revoked_at', c.revoked_at,
        'open_permits', coalesce((select greatest(0, x.permits - private.lease_consumed(x.id) - x.returned)
          from public.license_leases x
          where x.license_id = c.license_id and x.rc_serial = c.rc_serial and x.status = 'open'), 0)
      ) order by pj.created_at desc, pj.id, c.activated_at, c.rc_serial)
      from public.license_controllers c
      join public.licenses l on l.id = c.license_id
      join public.projects pj on pj.id = l.project_id
      where pj.organization_id = p_org), '[]'::jsonb),
    'drones', coalesce((select jsonb_agg(jsonb_build_object('aircraft_serial', d.serial, 'last_seen_at', d.last_seen_at)
        order by d.last_seen_at desc nulls last, d.serial)
      from (
        select btrim(s.serial) as serial, max(s.seen_at) as last_seen_at
        from (
          select u.aircraft_serial as serial, coalesce(u.confirmed_at, u.completed_at, u.reserved_at) as seen_at
          from public.license_usages u
          join public.licenses l on l.id = u.license_id
          join public.projects pj on pj.id = l.project_id
          where pj.organization_id = p_org
          union all
          select f.aircraft_serial, f.started_at
          from public.pilot_flight_logs f
          join public.projects pj on pj.id = f.project_id
          where pj.organization_id = p_org
        ) s
        where nullif(btrim(s.serial), '') is not null
        group by btrim(s.serial)
      ) d), '[]'::jsonb));
end $$;

-- Revocar un control. El trigger license_controllers_revoked pasa su lote abierto a perdido.
create or replace function public.admin_revoke_controller(p_controller uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_ctrl public.license_controllers;
begin
  if not private.is_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  perform 1 from public.licenses
    where id = (select c.license_id from public.license_controllers c where c.id = p_controller) for update;
  select * into v_ctrl from public.license_controllers where id = p_controller for update;
  if not found then raise exception 'controller_not_found' using errcode = 'P0002'; end if;
  if v_ctrl.revoked_at is not null then return; end if;
  update public.license_controllers set revoked_at = now() where id = p_controller;
end $$;

-- Restaurar un control revocado si cabe en max_controllers. Sus lotes perdidos se quedan como están.
create or replace function public.admin_restore_controller(p_controller uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_ctrl public.license_controllers; v_max int;
begin
  if not private.is_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  select l.max_controllers into v_max from public.licenses l
    where l.id = (select c.license_id from public.license_controllers c where c.id = p_controller) for update;
  select * into v_ctrl from public.license_controllers where id = p_controller for update;
  if not found then raise exception 'controller_not_found' using errcode = 'P0002'; end if;
  if v_ctrl.revoked_at is null then return; end if;
  if (select count(*) from public.license_controllers c
      where c.license_id = v_ctrl.license_id and c.revoked_at is null) >= v_max then
    raise exception 'controller_limit' using errcode = 'P0001';
  end if;
  update public.license_controllers set revoked_at = null where id = p_controller;
end $$;

revoke execute on function public.admin_license_overview(uuid), public.admin_client_overview(uuid),
  public.admin_client_pilots(uuid), public.admin_client_equipment(uuid),
  public.admin_revoke_controller(uuid), public.admin_restore_controller(uuid) from public, anon;
grant execute on function public.admin_license_overview(uuid), public.admin_client_overview(uuid),
  public.admin_client_pilots(uuid), public.admin_client_equipment(uuid),
  public.admin_revoke_controller(uuid), public.admin_restore_controller(uuid) to authenticated;
