-- Revierte 20261215000200_portal_datos.sql: restaura las tres RPC del dueño tal como en 20261214000100
-- y borra las funciones del portal y las compartidas. Los permisos de las RPC del dueño se conservan (create or replace).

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

drop function if exists public.portal_client_equipment(uuid);
drop function if exists public.portal_client_pilots(uuid);
drop function if exists public.portal_client_credits(uuid);
drop function if exists private.client_equipment(uuid);
drop function if exists private.client_pilots(uuid);
drop function if exists private.client_credits(uuid);
