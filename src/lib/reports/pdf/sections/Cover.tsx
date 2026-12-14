import { G, Image, Line, Page, Path, Svg, Text, View } from "@react-pdf/renderer";
import { fill } from "../../i18n";
import { H, SILHOUETTE, W } from "../BladeGuide";
import { bladesList, orDash, turbineModel } from "../format";
import { imageSource } from "../Picture";
import { COLORS, FONT_FAMILY, PAGE } from "../theme";
import type { SectionProps } from "../types";
import { Brand } from "./PageFrame";

const IMAGE_HEIGHT = 360;

function Field({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ width: "50%", paddingVertical: 6, paddingRight: 12, borderBottomWidth: 0.5, borderBottomColor: COLORS.rule }}>
      <Text style={{ fontSize: 7, color: COLORS.subtle, textTransform: "uppercase", letterSpacing: 0.8 }}>{label}</Text>
      <Text style={{ fontSize: 10.5, fontWeight: 600, color: COLORS.ink, marginTop: 1 }}>{value}</Text>
    </View>
  );
}

/** Banda neutra cuando no hay foto de portada: retícula de marca y silueta de pala. */
function NeutralBand() {
  const step = 24;
  const cols = Math.ceil(PAGE.width / step);
  const rows = Math.ceil(IMAGE_HEIGHT / step);
  const scale = (PAGE.width - 2 * PAGE.marginX) / W;
  return (
    <View style={{ height: IMAGE_HEIGHT, backgroundColor: COLORS.accentDeep }}>
      <Svg width={PAGE.width} height={IMAGE_HEIGHT} viewBox={`0 0 ${PAGE.width} ${IMAGE_HEIGHT}`}>
        {Array.from({ length: cols + 1 }, (_, i) => (
          <Line key={`v${i}`} x1={i * step} y1={0} x2={i * step} y2={IMAGE_HEIGHT} stroke="#16294F" strokeWidth={0.5} />
        ))}
        {Array.from({ length: rows + 1 }, (_, i) => (
          <Line key={`h${i}`} x1={0} y1={i * step} x2={PAGE.width} y2={i * step} stroke="#16294F" strokeWidth={0.5} />
        ))}
        <G transform={`translate(${PAGE.marginX}, ${(IMAGE_HEIGHT - H * scale) / 2}) scale(${scale})`}>
          <Path d={SILHOUETTE} fill="#13244A" stroke={COLORS.accentMuted} strokeWidth={0.8} />
        </G>
        <Line x1={PAGE.marginX} y1={IMAGE_HEIGHT - 32} x2={PAGE.marginX + 120} y2={IMAGE_HEIGHT - 32} stroke={COLORS.accent} strokeWidth={3} />
      </Svg>
    </View>
  );
}

export function Cover({ model, t, logo, cover }: SectionProps & { logo: Buffer; cover: Buffer | null }) {
  const c = t.cover;
  const coverSrc = imageSource(cover);
  return (
    <Page size="A4" style={{ fontFamily: FONT_FAMILY, color: COLORS.text, fontSize: 9 }}>
      <View
        style={{
          height: 76,
          paddingHorizontal: PAGE.marginX,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Brand logo={logo} size={30} color={COLORS.ink} />
        <Text style={{ fontSize: 8, color: COLORS.muted, letterSpacing: 0.6 }}>{model.reportCode}</Text>
      </View>

      {coverSrc ? (
        <Image src={coverSrc} style={{ width: PAGE.width, height: IMAGE_HEIGHT, objectFit: "cover" }} />
      ) : (
        <NeutralBand />
      )}

      <View style={{ paddingHorizontal: PAGE.marginX, paddingTop: 26 }}>
        <View style={{ height: 3, width: 36, backgroundColor: COLORS.accent, marginBottom: 10 }} />
        <Text style={{ fontSize: 26, fontWeight: 600, color: COLORS.ink, lineHeight: 1.15 }}>{t.documentTitle}</Text>
        <Text style={{ fontSize: 12, color: COLORS.muted, marginTop: 6 }}>
          {model.park.name} · {c.turbine} {model.turbine.name}
        </Text>

        <View style={{ flexDirection: "row", flexWrap: "wrap", marginTop: 18 }}>
          <Field label={c.park} value={model.park.name} />
          <Field label={c.turbine} value={model.turbine.name} />
          <Field label={c.model} value={turbineModel(model)} />
          <Field label={c.coords} value={orDash(model.coords)} />
          <Field label={c.blades} value={bladesList(model, t)} />
          <Field label={c.inspectionDate} value={model.inspectionDate} />
        </View>
      </View>

      <View
        style={{
          position: "absolute",
          left: PAGE.marginX,
          right: PAGE.marginX,
          bottom: 34,
          backgroundColor: COLORS.panel,
          borderLeftWidth: 3,
          borderLeftColor: COLORS.accentDeep,
          paddingVertical: 9,
          paddingHorizontal: 12,
        }}
      >
        <Text style={{ fontSize: 7, fontWeight: 600, color: COLORS.ink, textTransform: "uppercase", letterSpacing: 0.8 }}>
          {c.confidentialityTitle}
        </Text>
        <Text style={{ fontSize: 7, color: COLORS.muted, lineHeight: 1.45, marginTop: 3, textAlign: "justify" }}>
          {c.confidentiality}
        </Text>
        <Text style={{ fontSize: 7, color: COLORS.subtle, marginTop: 4 }}>
          {c.reportCode}: {model.reportCode} · {fill(t.footer.generated, { date: model.generatedAt })}
        </Text>
      </View>
    </Page>
  );
}
