import { Image, Page, Text, View } from "@react-pdf/renderer";
import type { ReactNode } from "react";
import { fill } from "../../i18n";
import { imageSource } from "../Picture";
import { COLORS, PAGE, s } from "../theme";
import type { SectionProps } from "../types";

const header = {
  position: "absolute" as const,
  top: 0,
  left: 0,
  right: 0,
  height: 50,
  paddingHorizontal: PAGE.marginX,
  flexDirection: "row" as const,
  alignItems: "center" as const,
  justifyContent: "space-between" as const,
  borderBottomWidth: 0.75,
  borderBottomColor: COLORS.rule,
};

const footer = {
  position: "absolute" as const,
  bottom: 0,
  left: 0,
  right: 0,
  height: 36,
  paddingHorizontal: PAGE.marginX,
  flexDirection: "row" as const,
  alignItems: "center" as const,
  justifyContent: "space-between" as const,
  borderTopWidth: 0.75,
  borderTopColor: COLORS.rule,
  fontSize: 7,
  color: COLORS.muted,
};

export function Brand({ logo, size, color }: { logo: Buffer; size: number; color: string }) {
  const src = imageSource(logo);
  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      {src ? <Image src={src} style={{ width: size, height: size, marginRight: size * 0.4 }} /> : null}
      <Text style={{ fontSize: size * 0.5, fontWeight: 600, letterSpacing: size * 0.14, color }}>
        NEXUS
      </Text>
    </View>
  );
}

function HeaderField({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ marginLeft: 18 }}>
      <Text style={{ fontSize: 6.5, color: COLORS.subtle, textTransform: "uppercase", letterSpacing: 0.6 }}>{label}</Text>
      <Text style={{ fontSize: 8, fontWeight: 600, color: COLORS.ink }}>{value}</Text>
    </View>
  );
}

/** Página A4 con encabezado (fecha del reporte, ID) y pie (generado, plataforma, nº de página). */
export function PageFrame({ model, t, logo, children }: SectionProps & { logo: Buffer; children: ReactNode }) {
  return (
    <Page size="A4" style={s.page}>
      <View style={header} fixed>
        <Brand logo={logo} size={18} color={COLORS.ink} />
        <View style={{ flexDirection: "row" }}>
          <HeaderField label={t.header.reportDate} value={model.inspectionDate} />
          <HeaderField label={t.header.reportId} value={model.reportCode} />
        </View>
      </View>
      {/* lineHeight va aquí y no en <Page>: heredado por el texto dinámico del pie, react-pdf no lo dibuja. */}
      <View style={s.body}>{children}</View>
      <View style={footer} fixed>
        <Text style={{ width: 160 }}>{fill(t.footer.generated, { date: model.generatedAt })}</Text>
        <Text style={{ fontWeight: 600, color: COLORS.accentMuted }}>{t.footer.platform}</Text>
        <Text
          style={{ width: 160, textAlign: "right" }}
          render={({ pageNumber, totalPages }) => fill(t.footer.page, { page: pageNumber, total: totalPages })}
        />
      </View>
    </Page>
  );
}
