-- Revierte 20261211000300_client_pilot_ai_runs.sql: restaura ai_runs_select de 20261118000200.
-- Revertir antes que 20261211000200. Con solo esta reversa aplicada, un piloto vuelve a leer ai_runs
-- (incluido findings_count) de las capturas de su proyecto asignado.
drop policy if exists ai_runs_select on public.ai_runs;
create policy ai_runs_select on public.ai_runs for select to authenticated
  using (exists (select 1 from public.captures c where c.id = capture_id));
