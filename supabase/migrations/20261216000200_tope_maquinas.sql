-- Tope de máquinas: una licencia no puede contratar más máquinas que los assets de los parques ligados al
-- proyecto (project_sites -> assets, de cualquier kind y de cualquier organización dueña del parque).
-- Es la misma regla con la que license-lease acepta una turbina.
--   - Insertar una licencia, subir machines_total, pasarla a otro proyecto o sacarla de 'finished' por encima
--     del tope: P0001 machines_over_project.
--   - Quitar un parque del proyecto, borrar un asset o moverlo de parque cuando deja el tope por debajo del
--     machines_total de una licencia 'active' o 'suspended': P0001 machines_under_license.
--     Las licencias 'finished' no bloquean.

create or replace function private.project_machine_cap(p uuid) returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.assets a join public.project_sites ps on ps.site_id = a.site_id
  where ps.project_id = p;
$$;

-- Envoltura para el web («máximo N» en la ficha de licencia): solo admin
create or replace function public.project_machine_cap(p uuid) returns int
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  return private.project_machine_cap(p);
end $$;

-- Licencias. Corre después de licenses_finish_on_update (orden alfabético de triggers BEFORE): si esa
-- regla deja la licencia en 'finished', aquí ya se ve así.
-- Bajar machines_total nunca se bloquea, aunque la licencia siga por encima del tope (datos anteriores).
create or replace function private.guard_license_machines() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_cap int;
begin
  if tg_op = 'UPDATE' and new.machines_total <= old.machines_total and new.project_id = old.project_id
     and not (old.status = 'finished' and new.status <> 'finished') then
    return new;
  end if;
  -- Bloquea los parques ligados y sus assets: quitar uno de ellos a la vez espera a esta transacción
  perform 1 from public.project_sites ps where ps.project_id = new.project_id for share;
  perform 1 from public.assets a join public.project_sites ps on ps.site_id = a.site_id
    where ps.project_id = new.project_id for share of a;
  v_cap := private.project_machine_cap(new.project_id);
  if new.machines_total > v_cap then
    raise exception 'machines_over_project' using errcode = 'P0001', detail = v_cap::text;
  end if;
  return new;
end $$;

create trigger licenses_machine_cap before insert or update of machines_total, status, project_id on public.licenses
  for each row execute function private.guard_license_machines();

-- Error si una licencia no terminada de p cuenta más máquinas que el tope que quedaría (p_cap).
-- El join con projects ignora el proyecto que se está borrando (cascade de project_sites y licencias).
create or replace function private.check_license_under_cap(p uuid, p_cap int) returns void
language plpgsql security definer set search_path = '' as $$
declare v_total int;
begin
  select max(l.machines_total) into v_total
  from public.licenses l join public.projects pj on pj.id = l.project_id
  where l.project_id = p and l.status <> 'finished';
  if v_total > p_cap then
    raise exception 'machines_under_license' using errcode = 'P0001', detail = v_total::text;
  end if;
end $$;

create or replace function private.guard_project_site_machines() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_cap int;
begin
  if tg_op = 'UPDATE' and new.project_id = old.project_id and new.site_id = old.site_id then
    return new;
  end if;
  v_cap := private.project_machine_cap(old.project_id)
    - (select count(*)::int from public.assets a where a.site_id = old.site_id)
    + case when tg_op = 'UPDATE' and new.project_id = old.project_id
        then (select count(*)::int from public.assets a where a.site_id = new.site_id) else 0 end;
  perform private.check_license_under_cap(old.project_id, v_cap);
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create trigger project_sites_machine_cap before delete or update of project_id, site_id on public.project_sites
  for each row execute function private.guard_project_site_machines();

-- Un asset que sale de su parque (borrado o movido) baja en uno el tope de cada proyecto que liga ese parque
-- y no liga también el parque destino.
create or replace function private.guard_asset_machines() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if tg_op = 'UPDATE' and new.site_id = old.site_id then
    return new;
  end if;
  for r in
    select ps.project_id from public.project_sites ps
    where ps.site_id = old.site_id
      and (tg_op = 'DELETE' or not exists (select 1 from public.project_sites x
        where x.project_id = ps.project_id and x.site_id = new.site_id))
  loop
    perform private.check_license_under_cap(r.project_id, private.project_machine_cap(r.project_id) - 1);
  end loop;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create trigger assets_machine_cap before delete or update of site_id on public.assets
  for each row execute function private.guard_asset_machines();

revoke execute on function private.project_machine_cap(uuid), public.project_machine_cap(uuid),
  private.guard_license_machines(), private.check_license_under_cap(uuid, int),
  private.guard_project_site_machines(), private.guard_asset_machines()
  from public, anon;
revoke execute on function private.project_machine_cap(uuid),
  private.guard_license_machines(), private.check_license_under_cap(uuid, int),
  private.guard_project_site_machines(), private.guard_asset_machines()
  from authenticated;
grant execute on function public.project_machine_cap(uuid) to authenticated;
