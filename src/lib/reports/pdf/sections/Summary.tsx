import { Text, View } from "@react-pdf/renderer";
import { SEVERITY_COLORS, fill } from "../../i18n";
import type { BladeId } from "../../types";
import { bladeLabel, unassignedCount } from "../format";
import { COLORS, onSeverity, s } from "../theme";
import type { SectionProps } from "../types";

const SEVERITIES = [5, 4, 3, 2, 1] as const;

function Kpi({ label, value, note, strong }: { label: string; value: number; note?: string; strong?: boolean }) {
  return (
    <View
      style={{
        flex: 1,
        marginRight: 8,
        paddingVertical: 9,
        paddingHorizontal: 10,
        backgroundColor: strong ? COLORS.accentDeep : COLORS.panel,
        borderRadius: 3,
      }}
    >
      <Text style={{ fontSize: 7, color: strong ? "#B8C4DB" : COLORS.muted, textTransform: "uppercase", letterSpacing: 0.6 }}>
        {label}
      </Text>
      <Text style={{ fontSize: 20, fontWeight: 600, color: strong ? COLORS.white : COLORS.ink, lineHeight: 1.2 }}>{value}</Text>
      {note ? <Text style={{ fontSize: 7, color: strong ? "#B8C4DB" : COLORS.muted }}>{note}</Text> : null}
    </View>
  );
}

export function Summary({ model, t }: SectionProps) {
  const { totals } = model;
  const maxCount = Math.max(1, ...SEVERITIES.map((n) => totals.bySeverity[n]));
  const none = unassignedCount(model);
  const maxSeverity = (blade: BladeId) => {
    const damages = model.blades.find((b) => b.blade === blade)?.damages ?? [];
    return damages.length === 0 ? null : Math.max(...damages.map((d) => d.severity));
  };
  const priorities = [
    totals.bySeverity[5] > 0 ? t.summary.priority5 : null,
    totals.bySeverity[4] > 0 ? t.summary.priority4 : null,
    totals.bySeverity[3] > 0 ? t.summary.priority3 : null,
    t.summary.regular,
    totals.all > 0 ? t.summary.review : null,
  ].filter((x): x is string => x !== null);

  return (
    <View>
      <Text style={s.h1}>{t.summary.title}</Text>
      <Text style={s.h2}>{t.summary.projectTitle}</Text>
      <Text style={s.p}>
        {fill(t.summary.intro, { turbine: model.turbine.name, park: model.park.name, date: model.inspectionDate })}
      </Text>

      <Text style={s.h2}>{t.summary.findingsTitle}</Text>
      <View style={{ flexDirection: "row", marginTop: 2, marginRight: -8 }}>
        <Kpi label={t.summary.totalDamages} value={totals.all} strong />
        {(["A", "B", "C"] as const).map((b) => {
          const max = maxSeverity(b);
          return (
            <Kpi
              key={b}
              label={bladeLabel(b, t)}
              value={totals.byBlade[b]}
              note={max === null ? undefined : fill(t.summary.maxSeverity, { cat: max })}
            />
          );
        })}
        {none > 0 ? <Kpi label={t.labels.noBlade} value={none} /> : null}
      </View>
      {totals.all === 0 ? <Text style={[s.p, { marginTop: 8 }]}>{t.summary.noDamages}</Text> : null}

      <Text style={s.h2}>{t.summary.bySeverityTitle}</Text>
      {SEVERITIES.map((n) => {
        const count = totals.bySeverity[n];
        return (
          <View key={n} style={{ flexDirection: "row", alignItems: "center", marginBottom: 5 }}>
            <Text style={[s.chip, { width: 40, backgroundColor: SEVERITY_COLORS[n], color: onSeverity(n) }]}>
              {fill(t.labels.category, { cat: n })}
            </Text>
            <Text style={{ width: 70, marginLeft: 8, color: COLORS.text }}>{t.categories[n].name}</Text>
            <View style={{ flex: 1, height: 9, backgroundColor: COLORS.panelStrong, borderRadius: 2 }}>
              {count > 0 ? (
                <View
                  style={{
                    width: `${(count / maxCount) * 100}%`,
                    height: 9,
                    backgroundColor: SEVERITY_COLORS[n],
                    borderRadius: 2,
                  }}
                />
              ) : null}
            </View>
            <Text style={{ width: 40, textAlign: "right", fontWeight: 600, color: COLORS.ink }}>{count}</Text>
          </View>
        );
      })}

      <Text style={s.h2}>{t.summary.recommendationsTitle}</Text>
      {priorities.map((p, i) => (
        <View key={i} style={{ flexDirection: "row", marginBottom: 4 }}>
          <Text style={{ width: 12, color: COLORS.accent }}>•</Text>
          <Text style={{ flex: 1 }}>{p}</Text>
        </View>
      ))}
    </View>
  );
}
