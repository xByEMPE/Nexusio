import { Text, View } from "@react-pdf/renderer";
import { COLORS, s } from "../theme";
import type { SectionProps } from "../types";

export function Recommendations({ t }: Pick<SectionProps, "t">) {
  const r = t.recommendations;
  return (
    <View>
      <Text style={s.h1}>{r.title}</Text>
      <Text style={s.p}>{r.intro}</Text>
      <View
        style={{
          marginTop: 6,
          padding: 12,
          backgroundColor: COLORS.panel,
          borderLeftWidth: 3,
          borderLeftColor: COLORS.accent,
        }}
      >
        <Text style={[s.p, { color: COLORS.ink }]}>{r.lead}</Text>
        {r.items.map((item, i) => (
          <View key={i} style={{ flexDirection: "row", marginTop: 3 }}>
            <Text style={{ width: 12, color: COLORS.accent }}>•</Text>
            <Text style={{ flex: 1 }}>{item}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
