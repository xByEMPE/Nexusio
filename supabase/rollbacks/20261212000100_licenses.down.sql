-- Revierte 20261212000100_licenses.sql. Borra todas las licencias y sus datos.
-- Revertir antes las migraciones posteriores de licencias (license_sync, trigger de capturas).
drop function if exists public.license_release_reservation(uuid);
drop function if exists public.license_release_forfeited(uuid);

drop table if exists public.license_events;
drop table if exists public.license_usages;
drop table if exists public.license_leases;
drop table if exists public.license_controllers;
drop table if exists public.licenses;

-- Los triggers se van con sus tablas
drop function if exists private.license_finish_on_update();
drop function if exists private.license_controller_revoked();
drop function if exists private.license_refresh_status(uuid);
drop function if exists private.license_available(uuid);
drop function if exists private.lease_consumed(uuid);
drop function if exists private.can_fly_project(uuid);

drop type if exists public.flight_method;
drop type if exists public.license_usage_state;
drop type if exists public.lease_status;
drop type if exists public.license_status;
drop type if exists public.license_package;
