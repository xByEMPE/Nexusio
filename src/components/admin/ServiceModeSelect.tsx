import { SelectField } from "@/components/inspections/admin/ActionForm";
import { SERVICE_MODE_LABEL, type ServiceMode } from "@/lib/admin/labels";

/** Selector «Tipo de contrato» del cliente (campo `service_mode`). Lo usan «Nuevo cliente» y el Resumen. */
export function ServiceModeSelect({ defaultValue = "full_platform" }: { defaultValue?: ServiceMode }) {
  return (
    <SelectField label="Tipo de contrato" name="service_mode" required defaultValue={defaultValue}>
      {Object.entries(SERVICE_MODE_LABEL).map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </SelectField>
  );
}
