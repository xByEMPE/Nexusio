-- Revierte 20261214000100_admin_clientes_licencias.sql. Borra el tipo de contrato de cada cliente.
drop function if exists public.admin_restore_controller(uuid);
drop function if exists public.admin_revoke_controller(uuid);
drop function if exists public.admin_client_equipment(uuid);
drop function if exists public.admin_client_pilots(uuid);
drop function if exists public.admin_client_overview(uuid);
drop function if exists public.admin_license_overview(uuid);

alter table public.organizations drop column if exists service_mode;
drop type if exists public.client_service_mode;
