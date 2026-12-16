import { Link, Text, View } from "@react-pdf/renderer";
import { SEVERITY_COLORS, fill } from "../../i18n";
import type { DamageEntry } from "../../types";
import { BladeGuide } from "../BladeGuide";
import { mm, radius, radiusRange, sectionLabel, sheetComment } from "../format";
import { Picture } from "../Picture";
import { COLORS, onSeverity, s } from "../theme";
import type { SectionProps } from "../types";

const SEGMENTS = [1, 2, 3, 4, 5] as const;

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.kvRow}>
      <Text style={[s.kvLabel, { width: 110 }]}>{label}</Text>
      <Text style={s.kvValue}>{value}</Text>
    </View>
  );
}

function Caption({ children }: { children: string }) {
  return <Text style={[s.small, { marginBottom: 3 }]}>{children}</Text>;
}

/** Ficha de un daño: cabe en una página; las imágenes ocupan el alto que queda. */
export function DamageSheet({
  entry,
  model,
  t,
  images,
}: SectionProps & { entry: DamageEntry; images: { full: Buffer | null; crop: Buffer | null } }) {
  const l = t.labels;
  const color = SEVERITY_COLORS[entry.severity];
  const fg = onSeverity(entry.severity);
  const { full, crop } = images;
  const imageBox = { flex: 1, backgroundColor: COLORS.panel };
  // «Radio inicio–fin» solo en Single Stop: en Standard la ficha es la de siempre aunque el daño lo tenga guardado.
  const range = model.method === "single_stop" ? radiusRange(entry.radiusStartM, entry.radiusEndM) : null;

  return (
    <View style={{ flexGrow: 1 }}>
      <View
        style={{
          backgroundColor: color,
          paddingVertical: 8,
          paddingHorizontal: 12,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          borderRadius: 3,
        }}
      >
        <Text style={{ fontSize: 14, fontWeight: 600, color: fg }}>{fill(l.damage, { n: entry.number })}</Text>
        <Text style={{ fontSize: 9, color: fg }}>{sectionLabel(entry, t)}</Text>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", marginTop: 8, marginBottom: 8 }}>
        <Text style={{ width: 70, fontSize: 8, fontWeight: 600, color: COLORS.ink }}>{l.severity}</Text>
        <View style={{ flex: 1, flexDirection: "row" }}>
          {SEGMENTS.map((n) => (
            <View
              key={n}
              style={{
                flex: 1,
                height: 10,
                marginRight: n < 5 ? 2 : 0,
                backgroundColor: n <= entry.severity ? color : COLORS.panelStrong,
              }}
            />
          ))}
        </View>
        <Text style={{ width: 110, textAlign: "right", fontSize: 8.5, fontWeight: 600, color: COLORS.ink }}>
          {fill(l.categoryNamed, { cat: entry.severity, name: t.categories[entry.severity].name })}
        </Text>
      </View>

      <View style={{ borderTopWidth: 0.5, borderTopColor: COLORS.rule }}>
        <Row label={l.section} value={sectionLabel(entry, t)} />
        <Row label={l.type} value={entry.typeLabel} />
        <Row label={l.radius} value={radius(entry.radiusM)} />
        {range !== null && <Row label={l.radiusRange} value={range} />}
        <Row label={l.longitudinal} value={mm(entry.lengthMm)} />
        <Row label={l.transverse} value={mm(entry.widthMm)} />
        <Row label={l.comment} value={sheetComment(entry, t)} />
      </View>

      <View style={{ marginTop: 12 }}>
        <BladeGuide
          radiusM={entry.radiusM}
          bladeLengthM={model.bladeLengthM}
          color={color}
          rootLabel={l.root}
          tipLabel={l.tip}
          caption={fill(l.radiusGuide, { radius: radius(entry.radiusM) })}
        />
      </View>

      <View style={{ flexGrow: 1, flexDirection: "row", marginTop: 12, minHeight: 150 }}>
        {full === null && crop === null ? (
          <Picture data={null} missing={l.imageNotAvailable} style={imageBox} />
        ) : (
          <>
            <View style={{ flex: 1, marginRight: crop ? 8 : 0 }}>
              <Caption>{l.fullImage}</Caption>
              <Picture data={full} missing={l.imageNotAvailable} style={imageBox} />
            </View>
            {crop ? (
              <View style={{ flex: 1 }}>
                <Caption>{l.crop}</Caption>
                <Picture data={crop} missing={l.imageNotAvailable} style={imageBox} />
              </View>
            ) : null}
          </>
        )}
      </View>

      <View style={{ alignItems: "center", marginTop: 8 }}>
        <Link src={entry.link} style={{ fontSize: 9, fontWeight: 600, color: COLORS.accent, textDecoration: "none" }}>
          {l.viewFullImage}
        </Link>
      </View>
    </View>
  );
}
