-- Revierte 20261212000300_licenses_captures.sql. Los usos ya confirmados se conservan.
drop trigger if exists captures_license_confirm on public.captures;
drop function if exists private.license_confirm_from_captures();
