"use client";

import { ActionForm } from "@/components/inspections/admin/ActionForm";
import { setRequiredBlades } from "@/app/admin/_actions/upload-closure";

/** Casillas A/B/C de una turbina con «Guardar». */
export function RequiredBladesForm({ projectId, assetId, required }: { projectId: string; assetId: string; required: string[] }) {
  return (
    <ActionForm action={setRequiredBlades} submitLabel="Guardar" successMessage="Palas guardadas." variant="secondary" inline>
      <input type="hidden" name="project_id" value={projectId} />
      <input type="hidden" name="asset_id" value={assetId} />
      {(["A", "B", "C"] as const).map((b) => (
        <label key={b} className="inline-flex items-center gap-1 text-sm">
          <input type="checkbox" name={`blade_${b}`} defaultChecked={required.includes(b)} />
          {b}
        </label>
      ))}
    </ActionForm>
  );
}
