-- Revierte 20261212000200_licenses_sync.sql. Los datos de licencias (lotes, usos, eventos) se conservan.
drop function if exists public.license_sync(uuid, text, uuid, jsonb, text);
