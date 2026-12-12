-- El piloto del cliente no ve daños: tampoco el conteo de la IA (ai_runs.findings_count).
-- ai_runs_select seguía a la visibilidad de la foto (definición vigente: 20261118000200), y el piloto lee las
-- capturas de su proyecto asignado. Se exige además admin, personal asignado (técnico o servicio: el worker de IA)
-- o miembro de lectura de la organización (is_org_member sin roles excluye a client_pilot desde 20261211000200).
drop policy ai_runs_select on public.ai_runs;
create policy ai_runs_select on public.ai_runs for select to authenticated
  using (exists (select 1 from public.captures c where c.id = capture_id
    and (private.is_admin() or private.is_assigned(c.project_id)
      or private.is_org_member(private.org_of_project(c.project_id)))));
