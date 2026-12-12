-- license_sync: la app de vuelo entrega su bitácora de usos (reporte) y recibe un lote de permisos.
-- security definer: el piloto no escribe directo en las tablas de licencias. Todo pasa con la fila de la licencia
-- bloqueada (for update), así que dos llamadas sobre la misma licencia se ejecutan una tras otra.
-- Respuesta (siempre las tres claves):
--   { "report": { applied, duplicates, anomalies, overage, returned } | null,
--     "lease": { v, lease_id, license_id, project_id, package, rc_serial, install_id, permits, machines_total,
--                machines_held, machines_confirmed, available, held: [{ asset_id, state }], issued_at } | null,
--     "refused": null | "license_inactive" | "controller_limit" | "controller_revoked" }
--   machines_held cuenta los usos en cualquier estado; machines_confirmed, solo los confirmados.
-- Errores: 22023 input_invalid | report_invalid; P0001 license_missing, forbidden_project, lease_not_found,
--   license_inactive, controller_limit, controller_revoked.
-- Si vino un reporte, ya aplicado, y luego la licencia o el control rechazan el lote, no se lanza error
-- (se perdería el reporte con el rollback): se devuelve lease = null y refused = '<código>'.
-- Un uso nuevo sin permiso libre en su lote queda con overage = true.
-- Un uso que ya existía sin lote (paquete B: capturas subidas antes del reporte) se ata al lote reportado si
-- este aún tiene permiso libre, y deja de ser overage.
-- El reporte se acepta por lease_id + install_id + licencia, aunque hoy esté conectado otro control: el
-- install_id es un UUID aleatorio por teléfono y así la app siempre puede vaciar su bitácora.
-- Si el reporte crea usos en un lote que ya no estaba abierto (respuesta perdida), el lote abierto de esa
-- instalación no se devuelve tal cual: se cierra y se emite uno nuevo con el saldo actual.

create or replace function public.license_sync(p_project uuid, p_rc_serial text, p_install_id uuid,
  p_report jsonb default null, p_label text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_lic public.licenses;
  v_lease public.license_leases;
  v_ctrl public.license_controllers;
  v_usage public.license_usages;
  v_events jsonb;
  v_ev record;
  v_anomaly text;
  v_state public.license_usage_state;
  v_over boolean;
  v_n int;
  v_applied int := 0;
  v_dups int := 0;
  v_anoms int := 0;
  v_overs int := 0;
  v_stale boolean := false;
  v_report jsonb;
  v_refused text;
  v_has_open boolean;
begin
  -- 1. Entradas, licencia (bloqueada) y acceso
  if p_project is null or p_install_id is null or p_rc_serial is null or length(p_rc_serial) not between 1 and 64
     or length(p_label) > 128 then
    raise exception 'input_invalid' using errcode = '22023';
  end if;
  if p_report is not null then
    begin
      v_events := p_report -> 'events';
      if jsonb_typeof(p_report) <> 'object' or (p_report ->> 'lease_id')::uuid is null
         or jsonb_typeof(v_events) is distinct from 'array'
         or jsonb_array_length(v_events) > 500
         or exists (select 1 from jsonb_array_elements(v_events) e
           where jsonb_typeof(e) <> 'object'
             or (e ->> 'client_event_id')::uuid is null
             or (e ->> 'asset_id')::uuid is null
             or coalesce(e ->> 'type', '') not in ('reserved', 'completed')
             or (e ->> 'method')::public.flight_method is null
             or not coalesce(isfinite((e ->> 'at')::timestamptz), false)
             or coalesce(jsonb_typeof(e -> 'aircraft_serial'), 'null') not in ('string', 'null')
             or length(e ->> 'aircraft_serial') > 128) then
        raise exception 'report_invalid' using errcode = '22023';
      end if;
    exception when data_exception then
      -- uuid, enum o fecha mal escritos
      raise exception 'report_invalid' using errcode = '22023';
    end;
  end if;

  select * into v_lic from public.licenses where project_id = p_project for update;
  if not found then
    raise exception 'license_missing' using errcode = 'P0001';
  end if;
  if not private.can_fly_project(p_project) then
    raise exception 'forbidden_project' using errcode = 'P0001';
  end if;
  -- Si el admin bajó machines_total hasta las confirmadas, la licencia ya está terminada
  perform private.license_refresh_status(v_lic.id);
  select * into v_lic from public.licenses where id = v_lic.id;

  -- 2. Reporte: se aplica antes de mirar el estado, para no perder la bitácora
  if p_report is not null then
    select * into v_lease from public.license_leases
    where id = (p_report ->> 'lease_id')::uuid and license_id = v_lic.id and install_id = p_install_id
    for update;
    if not found then
      raise exception 'lease_not_found' using errcode = 'P0001';
    end if;

    for v_ev in
      select (e ->> 'client_event_id')::uuid as client_event_id, (e ->> 'asset_id')::uuid as asset_id,
        e ->> 'type' as type, (e ->> 'method')::public.flight_method as method,
        (e ->> 'at')::timestamptz as at, e ->> 'aircraft_serial' as aircraft_serial
      from jsonb_array_elements(v_events) with ordinality t(e, ord)
      order by ord
    loop
      v_anomaly := case
        when not exists (
          select 1 from public.assets a join public.project_sites ps on ps.site_id = a.site_id
          where a.id = v_ev.asset_id and ps.project_id = v_lic.project_id) then 'asset_other_project'
        when not (v_lic.package = 'b_integral'
          or (v_lic.package = 'a_three_stop' and v_ev.method = 'three_stop')
          or (v_lic.package = 'a_one_stop' and v_ev.method = 'one_stop')) then 'method_not_in_package'
      end;

      insert into public.license_events (client_event_id, license_id, lease_id, asset_id, type, method, at, aircraft_serial, anomaly)
      values (v_ev.client_event_id, v_lic.id, v_lease.id, v_ev.asset_id, v_ev.type, v_ev.method, v_ev.at, v_ev.aircraft_serial, v_anomaly)
      on conflict (client_event_id) do nothing;
      get diagnostics v_n = row_count;
      if v_n = 0 then
        v_dups := v_dups + 1;
        continue;
      end if;
      v_applied := v_applied + 1;
      if v_anomaly is not null then
        v_anoms := v_anoms + 1;
      end if;
      continue when v_anomaly = 'asset_other_project';

      -- Crear o avanzar el uso; nunca baja de estado. En el paquete A, completed confirma.
      v_state := case when v_ev.type = 'reserved' then 'reserved'
        when v_lic.package = 'b_integral' then 'completed' else 'confirmed' end;
      select * into v_usage from public.license_usages
      where license_id = v_lic.id and asset_id = v_ev.asset_id
      for update;
      if not found then
        -- v_lease es el lote tal como llegó (aún sin cerrar): sin permiso libre, el uso es overage
        v_over := private.lease_consumed(v_lease.id) >= v_lease.permits - v_lease.returned;
        insert into public.license_usages (license_id, project_id, asset_id, method, state, lease_id, rc_serial,
          aircraft_serial, overage, reserved_at, completed_at, confirmed_at)
        values (v_lic.id, v_lic.project_id, v_ev.asset_id, v_ev.method, v_state, v_lease.id, v_lease.rc_serial,
          v_ev.aircraft_serial, v_over, v_ev.at,
          case when v_state >= 'completed' then v_ev.at end,
          case when v_state = 'confirmed' then v_ev.at end);
        if v_over then
          v_overs := v_overs + 1;
        end if;
        if v_lease.status <> 'open' then
          v_stale := true;
        end if;
      else
        -- Uso sin lote (lo creó una subida de capturas): se ata al lote reportado si le queda permiso libre.
        -- No es un uso nuevo: no marca v_stale.
        if v_usage.lease_id is null
           and private.lease_consumed(v_lease.id) < v_lease.permits - v_lease.returned then
          update public.license_usages
          set lease_id = v_lease.id, overage = false,
            rc_serial = coalesce(rc_serial, v_lease.rc_serial),
            method = coalesce(method, v_ev.method),
            aircraft_serial = coalesce(aircraft_serial, v_ev.aircraft_serial)
          where id = v_usage.id;
        end if;
        if v_state > v_usage.state then
          update public.license_usages
          set state = v_state,
            completed_at = coalesce(completed_at, case when v_state >= 'completed' then v_ev.at end),
            confirmed_at = coalesce(confirmed_at, case when v_state = 'confirmed' then v_ev.at end)
          where id = v_usage.id;
        end if;
      end if;
    end loop;

    if v_lease.status = 'open' then
      update public.license_leases
      set status = 'closed', closed_at = now(), returned = greatest(0, permits - private.lease_consumed(id))
      where id = v_lease.id
      returning * into v_lease;
    end if;
    perform private.license_refresh_status(v_lic.id);
    select * into v_lic from public.licenses where id = v_lic.id;
    v_report := jsonb_build_object('applied', v_applied, 'duplicates', v_dups, 'anomalies', v_anoms,
      'overage', v_overs, 'returned', v_lease.returned);
  end if;

  -- 3 y 4. Estado de la licencia y control
  if v_lic.status <> 'active' then
    v_refused := 'license_inactive';
  else
    select * into v_ctrl from public.license_controllers
    where license_id = v_lic.id and rc_serial = p_rc_serial
    for update;
    if not found then
      if (select count(*) from public.license_controllers c where c.license_id = v_lic.id and c.revoked_at is null)
         >= v_lic.max_controllers then
        v_refused := 'controller_limit';
      else
        insert into public.license_controllers (license_id, rc_serial, label, install_id, last_seen_at)
        values (v_lic.id, p_rc_serial, p_label, p_install_id, now());
      end if;
    elsif v_ctrl.revoked_at is not null then
      v_refused := 'controller_revoked';
    else
      update public.license_controllers
      set install_id = p_install_id, label = coalesce(p_label, label), last_seen_at = now()
      where id = v_ctrl.id;
    end if;
  end if;
  if v_refused is not null then
    if v_report is null then
      raise exception using message = v_refused, errcode = 'P0001';
    end if;
    return jsonb_build_object('report', v_report, 'lease', null, 'refused', v_refused);
  end if;

  -- 5 y 6. El lote abierto de la misma instalación se devuelve tal cual, salvo que el reporte haya creado usos
  -- en un lote que ya no estaba abierto: entonces se cierra. El de otra instalación se pierde. Si no queda
  -- lote abierto, se emite uno nuevo con el saldo actual.
  select * into v_lease from public.license_leases
  where license_id = v_lic.id and rc_serial = p_rc_serial and status = 'open'
  for update;
  v_has_open := found;
  if v_has_open and v_lease.install_id <> p_install_id then
    update public.license_leases set status = 'forfeited', closed_at = now() where id = v_lease.id;
    v_has_open := false;
  elsif v_has_open and v_stale then
    update public.license_leases
    set status = 'closed', closed_at = now(), returned = greatest(0, permits - private.lease_consumed(id))
    where id = v_lease.id;
    v_has_open := false;
  end if;
  if not v_has_open then
    insert into public.license_leases (license_id, rc_serial, install_id, permits)
    values (v_lic.id, p_rc_serial, p_install_id,
      least(v_lic.lease_size, greatest(private.license_available(v_lic.id), 0)))
    returning * into v_lease;
  end if;

  -- 7. Respuesta (Task 4 la firma)
  return jsonb_build_object('report', v_report, 'refused', null, 'lease', jsonb_build_object(
    'v', 1,
    'lease_id', v_lease.id,
    'license_id', v_lic.id,
    'project_id', v_lic.project_id,
    'package', v_lic.package,
    'rc_serial', v_lease.rc_serial,
    'install_id', v_lease.install_id,
    'permits', v_lease.permits,
    'machines_total', v_lic.machines_total,
    'machines_held', (select count(*) from public.license_usages u where u.license_id = v_lic.id),
    'machines_confirmed', (select count(*) from public.license_usages u where u.license_id = v_lic.id and u.state = 'confirmed'),
    'available', greatest(private.license_available(v_lic.id), 0),
    'held', coalesce((select jsonb_agg(jsonb_build_object('asset_id', u.asset_id, 'state', u.state) order by u.asset_id)
      from public.license_usages u where u.license_id = v_lic.id), '[]'::jsonb),
    'issued_at', v_lease.issued_at));
end $$;

revoke execute on function public.license_sync(uuid, text, uuid, jsonb, text) from public, anon;
grant execute on function public.license_sync(uuid, text, uuid, jsonb, text) to authenticated;
