-- Portal del cliente (4b): datos de Créditos, Personal y Equipos compartidos entre el panel del dueño y el portal.
-- Las consultas de 20261214000100 pasan a private.client_*; las RPC admin_client_* las llaman sin cambiar su resultado
-- y las nuevas portal_client_* (solo Gerente) devuelven menos campos. No dependen de service_mode.

-- Créditos por proyecto (más nuevos primero) y total disponible en licencias activas
create or replace function private.client_credits(p_org uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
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
    'available_active', coalesce((select sum(private.license_available(l.id))::int
      from public.licenses l join public.projects pj on pj.id = l.project_id
      where pj.organization_id = p_org and l.status = 'active'), 0));
$$;

-- Pilotos del cliente. flight_seconds suma todo su tiempo; projects solo los de este cliente asignados a él.
create or replace function private.client_pilots(p_org uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_agg(jsonb_build_object(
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
$$;

-- Equipos del cliente: controles de sus licencias y drones vistos en usos y registros de vuelo de sus proyectos
create or replace function private.client_equipment(p_org uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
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
$$;

revoke execute on function private.client_credits(uuid), private.client_pilots(uuid), private.client_equipment(uuid)
  from public, anon, authenticated;

-- Panel del dueño: mismo resultado que en 20261214000100, ahora desde las funciones compartidas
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
        where m.organization_id = p_org and m.role = 'client_pilot'),
      'client_flight_seconds', (select coalesce(sum(f.seconds), 0)::bigint from public.pilot_flight_logs f
        join public.projects pj on pj.id = f.project_id where pj.organization_id = p_org)));
end $$;

create or replace function public.admin_client_pilots(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  return private.client_pilots(p_org);
end $$;

create or replace function public.admin_client_equipment(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  return private.client_equipment(p_org);
end $$;

-- Portal: solo el Gerente activo de ese cliente. Cada RPC rearma su salida con una lista explícita de claves:
-- una clave que se agregue después a private.client_* no llega al portal por accidente.
create or replace function public.portal_client_credits(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_cr jsonb;
begin
  if not private.is_org_member(p_org, array['client_manager']::public.org_member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  v_cr := private.client_credits(p_org);
  return jsonb_build_object(
    'projects', coalesce((select jsonb_agg(jsonb_build_object(
        'project_id', p -> 'project_id', 'name', p -> 'name',
        'license', case when jsonb_typeof(p -> 'license') = 'object'
          then jsonb_build_object('package', p -> 'license' -> 'package', 'status', p -> 'license' -> 'status')
          else 'null'::jsonb end,
        'contracted', p -> 'contracted', 'confirmed', p -> 'confirmed', 'available', p -> 'available') order by t.ord)
      from jsonb_array_elements(v_cr -> 'projects') with ordinality t(p, ord)), '[]'::jsonb),
    'available_active', v_cr -> 'available_active');
end $$;

create or replace function public.portal_client_pilots(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_org_member(p_org, array['client_manager']::public.org_member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'user_id', p -> 'user_id', 'full_name', p -> 'full_name', 'email', p -> 'email',
      'is_active', p -> 'is_active', 'license_number', p -> 'license_number',
      'flight_seconds', p -> 'flight_seconds', 'projects', p -> 'projects') order by t.ord)
    from jsonb_array_elements(private.client_pilots(p_org)) with ordinality t(p, ord)), '[]'::jsonb);
end $$;

-- Sin id, license_id, project_id ni revoked_at: el estado dice activo o quitado
create or replace function public.portal_client_equipment(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_eq jsonb;
begin
  if not private.is_org_member(p_org, array['client_manager']::public.org_member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  v_eq := private.client_equipment(p_org);
  return jsonb_build_object(
    'controllers', coalesce((select jsonb_agg(jsonb_build_object(
        'rc_serial', c -> 'rc_serial', 'label', c -> 'label', 'project_name', c -> 'project_name',
        'status', case when c -> 'revoked_at' = 'null'::jsonb then 'active' else 'revoked' end,
        'activated_at', c -> 'activated_at', 'last_seen_at', c -> 'last_seen_at',
        'open_permits', c -> 'open_permits') order by t.ord)
      from jsonb_array_elements(v_eq -> 'controllers') with ordinality t(c, ord)), '[]'::jsonb),
    'drones', coalesce((select jsonb_agg(jsonb_build_object(
        'aircraft_serial', d -> 'aircraft_serial', 'last_seen_at', d -> 'last_seen_at') order by t.ord)
      from jsonb_array_elements(v_eq -> 'drones') with ordinality t(d, ord)), '[]'::jsonb));
end $$;

revoke execute on function public.portal_client_credits(uuid), public.portal_client_pilots(uuid),
  public.portal_client_equipment(uuid) from public, anon;
grant execute on function public.portal_client_credits(uuid), public.portal_client_pilots(uuid),
  public.portal_client_equipment(uuid) to authenticated;
