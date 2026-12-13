-- Revierte 20261216000200_tope_maquinas.sql: quita los triggers del tope de máquinas y sus funciones.
-- No cambia ninguna definición anterior. Las licencias ya creadas no se tocan.

drop trigger if exists licenses_machine_cap on public.licenses;
drop trigger if exists project_sites_machine_cap on public.project_sites;
drop trigger if exists assets_machine_cap on public.assets;

drop function if exists private.guard_license_machines();
drop function if exists private.guard_project_site_machines();
drop function if exists private.guard_asset_machines();
drop function if exists private.check_license_under_cap(uuid, int);
drop function if exists public.project_machine_cap(uuid);
drop function if exists private.project_machine_cap(uuid);
