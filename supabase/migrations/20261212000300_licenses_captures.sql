-- Paquete B: subir capturas de una turbina confirma su uso de licencia (statement-level, sobre public.captures).
-- Nunca hace fallar el insert de capturas: sin saldo el uso se acepta y se marca overage.

create or replace function private.license_confirm_from_captures() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_lease uuid;
  v_overage boolean;
  v_lic_id uuid;
begin
  for r in
    select l.id as license_id, l.project_id, i.asset_id
    from (select distinct inspection_id from new_caps) c
    join public.inspections i on i.id = c.inspection_id
    join public.licenses l on l.project_id = i.project_id and l.package = 'b_integral'
    group by l.id, l.project_id, i.asset_id
    -- Orden estable: en un lote, qué turbinas reciben lote perdido/saldo y cuáles overage sigue este orden (licencia, turbina)
    order by l.id, i.asset_id
  loop
    -- R10: bloquear la licencia antes de leer el saldo o escribir usos (orden estable por id)
    perform 1 from public.licenses where id = r.license_id for update;

    update public.license_usages
      set state = 'confirmed', confirmed_at = now()
      where license_id = r.license_id and asset_id = r.asset_id and state <> 'confirmed';
    if not found and not exists (
      select 1 from public.license_usages where license_id = r.license_id and asset_id = r.asset_id) then
      -- Uso nuevo: primero el lote perdido más antiguo con permiso libre (for update: se vuelve a comprobar
      -- el permiso libre con el lote bloqueado)
      select x.id into v_lease from public.license_leases x
        where x.license_id = r.license_id and x.status = 'forfeited'
          and x.permits - private.lease_consumed(x.id) - x.returned > 0
        order by x.issued_at, x.id limit 1
        for update;
      if v_lease is not null then
        v_overage := false;
      else
        v_overage := private.license_available(r.license_id) <= 0;
      end if;
      insert into public.license_usages (license_id, project_id, asset_id, state, lease_id, overage, confirmed_at)
        values (r.license_id, r.project_id, r.asset_id, 'confirmed', v_lease, v_overage, now());
    end if;
    v_lease := null;
  end loop;

  -- Estado de cada licencia tocada
  for v_lic_id in
    select distinct l.id from (select distinct inspection_id from new_caps) c
    join public.inspections i on i.id = c.inspection_id
    join public.licenses l on l.project_id = i.project_id and l.package = 'b_integral'
  loop
    perform private.license_refresh_status(v_lic_id);
  end loop;
  return null;
end $$;

revoke execute on function private.license_confirm_from_captures() from public, anon, authenticated;

create trigger captures_license_confirm after insert on public.captures
  referencing new table as new_caps for each statement execute function private.license_confirm_from_captures();
