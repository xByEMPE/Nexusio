-- Licencias por proyecto: tablas, permisos (RLS) y saldo. Las emite y concilia license_sync (migraciones siguientes).

create type public.license_package as enum ('a_three_stop', 'a_one_stop', 'b_integral');
create type public.license_status as enum ('active', 'suspended', 'finished');
create type public.lease_status as enum ('open', 'closed', 'forfeited');
create type public.license_usage_state as enum ('reserved', 'completed', 'confirmed');
create type public.flight_method as enum ('three_stop', 'one_stop');

create table public.licenses (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null unique references public.projects (id) on delete cascade,
  package public.license_package not null,
  machines_total int not null check (machines_total > 0),
  max_controllers int not null check (max_controllers > 0),
  lease_size int not null default 5 check (lease_size between 1 and 100),
  status public.license_status not null default 'active',
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.license_controllers (
  id uuid primary key default gen_random_uuid(),
  license_id uuid not null references public.licenses (id) on delete cascade,
  rc_serial text not null check (length(rc_serial) between 1 and 64),
  label text,
  install_id uuid not null,
  activated_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  unique (license_id, rc_serial)
);

create table public.license_leases (
  id uuid primary key default gen_random_uuid(),
  license_id uuid not null references public.licenses (id) on delete cascade,
  rc_serial text not null,
  install_id uuid not null,
  permits int not null check (permits >= 0),
  status public.lease_status not null default 'open',
  issued_at timestamptz not null default now(),
  closed_at timestamptz,
  returned int not null default 0 check (returned >= 0),
  unique (id, license_id)
);
-- Un solo lote abierto por control
create unique index license_leases_one_open on public.license_leases (license_id, rc_serial) where status = 'open';

create table public.license_usages (
  id uuid primary key default gen_random_uuid(),
  license_id uuid not null references public.licenses (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  asset_id uuid not null references public.assets (id),
  method public.flight_method,
  state public.license_usage_state not null,
  lease_id uuid,
  rc_serial text,
  aircraft_serial text,
  overage boolean not null default false,
  reserved_at timestamptz,
  completed_at timestamptz,
  confirmed_at timestamptz,
  unique (license_id, asset_id),
  -- El lote debe ser de la misma licencia (lease_id nulo: MATCH SIMPLE omite la comprobación)
  foreign key (lease_id, license_id) references public.license_leases (id, license_id)
);
create index license_usages_lease_idx on public.license_usages (lease_id);

-- Bitácora cruda de eventos de la app: aquí vive la idempotencia (client_event_id)
create table public.license_events (
  client_event_id uuid primary key,
  license_id uuid not null references public.licenses (id) on delete cascade,
  lease_id uuid,
  asset_id uuid,
  type text not null check (type in ('reserved', 'completed')),
  method public.flight_method,
  at timestamptz,
  aircraft_serial text,
  anomaly text,
  received_at timestamptz not null default now(),
  foreign key (lease_id, license_id) references public.license_leases (id, license_id)
);

create trigger licenses_updated_at before update on public.licenses
  for each row execute function private.set_updated_at();
create trigger licenses_audit after insert or update or delete on public.licenses
  for each row execute function private.audit_change();

-- Regla única de acceso de licencias
create or replace function private.can_fly_project(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_assigned(p) or private.is_client_pilot_assigned(p);
$$;

create or replace function private.lease_consumed(l uuid) returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.license_usages where lease_id = l;
$$;

-- disponible = total - usos registrados - permisos aún retenidos por lotes abiertos o perdidos
create or replace function private.license_available(lic uuid) returns int
language sql stable security definer set search_path = '' as $$
  select l.machines_total
    - (select count(*)::int from public.license_usages u where u.license_id = l.id)
    - coalesce((select sum(greatest(0, x.permits - private.lease_consumed(x.id) - x.returned))::int
        from public.license_leases x where x.license_id = l.id and x.status in ('open', 'forfeited')), 0)
  from public.licenses l where l.id = lic;
$$;

create or replace function private.license_refresh_status(lic uuid) returns void
language sql security definer set search_path = '' as $$
  update public.licenses l set status = 'finished'
  where l.id = lic and l.status = 'active'
    and (select count(*) from public.license_usages u where u.license_id = l.id and u.state = 'confirmed') >= l.machines_total;
$$;

-- R10: todo lo que mueve el saldo bloquea primero la fila de la licencia, luego lotes y usos
create or replace function public.license_release_forfeited(p_lease uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare v_lease public.license_leases; v_free int;
begin
  if not private.is_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  perform 1 from public.licenses
    where id = (select x.license_id from public.license_leases x where x.id = p_lease) for update;
  select * into v_lease from public.license_leases where id = p_lease for update;
  if not found or v_lease.status <> 'forfeited' then
    raise exception 'lease_not_forfeited' using errcode = 'P0001';
  end if;
  v_free := greatest(0, v_lease.permits - private.lease_consumed(p_lease) - v_lease.returned);
  update public.license_leases set returned = returned + v_free where id = p_lease;
  return v_free;
end $$;

create or replace function public.license_release_reservation(p_usage uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'not_allowed' using errcode = '42501'; end if;
  perform 1 from public.licenses
    where id = (select u.license_id from public.license_usages u where u.id = p_usage) for update;
  delete from public.license_usages where id = p_usage and state = 'reserved';
  if not found then raise exception 'usage_not_reserved' using errcode = 'P0001'; end if;
end $$;

-- Revocar un control: su lote abierto pasa a perdido, para que el admin pueda liberar sus permisos
create or replace function private.license_controller_revoked() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.revoked_at is null and new.revoked_at is not null then
    perform 1 from public.licenses where id = new.license_id for update;
    update public.license_leases set status = 'forfeited', closed_at = now()
      where license_id = new.license_id and rc_serial = new.rc_serial and status = 'open';
  end if;
  return null;
end $$;

create trigger license_controllers_revoked after update of revoked_at on public.license_controllers
  for each row execute function private.license_controller_revoked();

-- Bajar machines_total (o reactivar) con las confirmadas ya en el total: la licencia queda terminada
create or replace function private.license_finish_on_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'active' and (select count(*) from public.license_usages u
      where u.license_id = new.id and u.state = 'confirmed') >= new.machines_total then
    new.status := 'finished';
  end if;
  return new;
end $$;

create trigger licenses_finish_on_update before update of machines_total, status on public.licenses
  for each row execute function private.license_finish_on_update();

revoke execute on function private.can_fly_project(uuid), private.lease_consumed(uuid), private.license_available(uuid),
  private.license_refresh_status(uuid), public.license_release_forfeited(uuid), public.license_release_reservation(uuid),
  private.license_controller_revoked(), private.license_finish_on_update()
  from public, anon;
revoke execute on function private.lease_consumed(uuid), private.license_available(uuid), private.license_refresh_status(uuid),
  private.license_controller_revoked(), private.license_finish_on_update()
  from authenticated;
grant execute on function private.can_fly_project(uuid), public.license_release_forfeited(uuid), public.license_release_reservation(uuid)
  to authenticated;

-- RLS
alter table public.licenses enable row level security;
alter table public.license_controllers enable row level security;
alter table public.license_leases enable row level security;
alter table public.license_usages enable row level security;
alter table public.license_events enable row level security;

create policy licenses_select on public.licenses for select to authenticated
  using (private.is_admin() or private.can_fly_project(project_id));
create policy licenses_insert on public.licenses for insert to authenticated with check (private.is_admin());
create policy licenses_update on public.licenses for update to authenticated using (private.is_admin()) with check (private.is_admin());
create policy licenses_delete on public.licenses for delete to authenticated using (private.is_admin());

create policy license_controllers_select on public.license_controllers for select to authenticated using (private.is_admin());
create policy license_controllers_insert on public.license_controllers for insert to authenticated with check (private.is_admin());
create policy license_controllers_update on public.license_controllers for update to authenticated using (private.is_admin()) with check (private.is_admin());
create policy license_controllers_delete on public.license_controllers for delete to authenticated using (private.is_admin());

create policy license_leases_select on public.license_leases for select to authenticated using (private.is_admin());
create policy license_usages_select on public.license_usages for select to authenticated using (private.is_admin());
create policy license_events_select on public.license_events for select to authenticated using (private.is_admin());

revoke all on public.licenses, public.license_controllers, public.license_leases, public.license_usages, public.license_events from anon;
revoke insert, update, delete on public.license_leases, public.license_usages, public.license_events from authenticated;
