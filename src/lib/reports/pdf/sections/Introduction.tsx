import { Text, View } from "@react-pdf/renderer";
import { fill } from "../../i18n";
import { DASH, bladeBreakdown, droneName, orDash, turbineModel } from "../format";
import { COLORS, s } from "../theme";
import type { SectionProps } from "../types";

function InfoCell({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ width: "50%", flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: COLORS.rule }}>
      <Text style={[s.kvLabel, { width: 110 }]}>{label}</Text>
      <Text style={s.kvValue}>{value}</Text>
    </View>
  );
}

export function Introduction({ model, t }: SectionProps) {
  const i = t.introduction;
  const drone = model.drone ? fill(i.droneKnown, { drone: droneName(model.drone) }) : i.droneUnknown;
  return (
    <View>
      <Text style={s.h1}>{i.title}</Text>

      <Text style={[s.h2, { marginTop: 0 }]}>{i.dateTurbineTitle}</Text>
      <Text style={s.p}>
        {fill(i.dateTurbine, { date: model.inspectionDate, turbine: model.turbine.name, park: model.park.name })}
      </Text>

      <Text style={s.h2}>{i.technologyTitle}</Text>
      <Text style={s.p}>{fill(i.technology, { drone })}</Text>

      <Text style={s.h2}>{i.objectiveTitle}</Text>
      <Text style={s.p}>
        {fill(i.objective, { blades: model.bladesInspected.join(", ") || DASH, turbine: model.turbine.name, total: model.totals.all })}
      </Text>

      <Text style={s.h2}>{i.generalTitle}</Text>
      <Text style={s.p}>{i.general}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", borderTopWidth: 0.5, borderTopColor: COLORS.rule, marginTop: 2 }}>
        <InfoCell label={i.park} value={model.park.name} />
        <InfoCell label={i.location} value={orDash(model.coords)} />
        <InfoCell label={i.turbineType} value={turbineModel(model)} />
        <InfoCell label={i.turbineNumber} value={model.turbine.name} />
        <InfoCell label={i.inspectionDate} value={model.inspectionDate} />
        <InfoCell label={i.totalDamages} value={String(model.totals.all)} />
      </View>
      <Text style={[s.small, { marginTop: 4 }]}>
        {fill(i.byBladeDetail, { detail: bladeBreakdown(model, t) })}
      </Text>
    </View>
  );
}
