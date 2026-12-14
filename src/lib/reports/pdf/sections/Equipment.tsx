import { Text, View } from "@react-pdf/renderer";
import { fill } from "../../i18n";
import { DASH, droneName, orDash } from "../format";
import { s } from "../theme";
import type { SectionProps } from "../types";

export function Equipment({ model, t }: SectionProps) {
  const e = t.equipment;
  const d = model.drone;
  const rows: [string, string][] = d
    ? [
        [e.drone, droneName(d)],
        [e.manufacturer, orDash(d.manufacturer)],
        [e.sensor, orDash(d.sensor)],
        [e.resolution, d.resolutionMp === null ? DASH : fill(e.resolutionValue, { mp: d.resolutionMp })],
        [e.aperture, orDash(d.aperture)],
        [e.shutter, orDash(d.shutter)],
        [e.focal, orDash(d.focal)],
        [e.notes, orDash(model.lang === "es" ? d.notesEs : d.notesEn)],
      ]
    : [];
  return (
    <View style={{ marginTop: 16 }}>
      <Text style={s.h1}>{e.title}</Text>
      {d ? (
        <View>
          <Text style={s.p}>{e.intro}</Text>
          {rows.map(([label, value]) => (
            <View key={label} style={s.kvRow} wrap={false}>
              <Text style={[s.kvLabel, { width: 130 }]}>{label}</Text>
              <Text style={s.kvValue}>{value}</Text>
            </View>
          ))}
        </View>
      ) : (
        <Text style={s.p}>{e.noDrone}</Text>
      )}
    </View>
  );
}
