import { existsSync } from "node:fs";
import path from "node:path";
import { Font, StyleSheet } from "@react-pdf/renderer";
import { SEVERITY_DARK_TEXT } from "../i18n";
import { longWordParts } from "./format";

export const FONT_FAMILY = "Geist";

let fontsRegistered = false;

/**
 * Geist (OFL, `public/fonts/reportes/`) embebida; sin fuentes remotas. Sin guiones de corte salvo en
 * tokens largos sin espacios (ver `longWordParts`). Si falta un archivo lanza un error con su ruta y no
 * marca el registro, para reintentar en la siguiente llamada.
 */
export function registerReportFonts(): void {
  if (fontsRegistered) return;
  const dir = path.join(process.cwd(), "public", "fonts", "reportes");
  const fonts = [
    { src: path.join(dir, "Geist-Regular.ttf"), fontWeight: 400 },
    { src: path.join(dir, "Geist-SemiBold.ttf"), fontWeight: 600 },
  ];
  for (const f of fonts) {
    if (!existsSync(f.src)) throw new Error(`Fuente del reporte no encontrada: ${f.src}`);
  }
  Font.register({ family: FONT_FAMILY, fonts });
  Font.registerHyphenationCallback(longWordParts);
  fontsRegistered = true;
}

/** Paleta clara para impresión, derivada de los tokens de marca NEXUS. */
export const COLORS = {
  ink: "#0B0D12",
  text: "#1F2430",
  muted: "#5B6474",
  subtle: "#8A93A3",
  rule: "#D9DEE7",
  panel: "#F3F5F9",
  panelStrong: "#E6EAF1",
  accent: "#2F7BFE",
  accentDeep: "#0A1B3D",
  accentMuted: "#5F72A0",
  white: "#FFFFFF",
};

export const PAGE = {
  width: 595.28,
  height: 841.89,
  marginX: 40,
  top: 74,
  bottom: 58,
};

/** Texto sobre el color de una categoría (oscuro en las claras, ver SEVERITY_DARK_TEXT). */
export function onSeverity(severity: 1 | 2 | 3 | 4 | 5): string {
  return SEVERITY_DARK_TEXT[severity] ? COLORS.ink : COLORS.white;
}

export const s = StyleSheet.create({
  page: {
    fontFamily: FONT_FAMILY,
    fontSize: 9,
    color: COLORS.text,
    paddingTop: PAGE.top,
    paddingBottom: PAGE.bottom,
    paddingHorizontal: PAGE.marginX,
  },
  body: { flexGrow: 1, fontSize: 9, lineHeight: 1.45 },
  eyebrow: {
    fontSize: 7.5,
    fontWeight: 600,
    letterSpacing: 1.2,
    color: COLORS.accentMuted,
    textTransform: "uppercase",
    marginBottom: 4,
  },
  h1: { fontSize: 18, fontWeight: 600, color: COLORS.ink, lineHeight: 1.2, marginBottom: 12 },
  h2: { fontSize: 11.5, fontWeight: 600, color: COLORS.ink, lineHeight: 1.25, marginTop: 12, marginBottom: 6 },
  p: { marginBottom: 6 },
  small: { fontSize: 7.5, color: COLORS.muted },
  bold: { fontWeight: 600 },
  rule: { borderBottomWidth: 0.75, borderBottomColor: COLORS.rule },
  // Tabla genérica
  th: {
    flexDirection: "row",
    backgroundColor: COLORS.accentDeep,
    color: COLORS.white,
    fontSize: 7.5,
    fontWeight: 600,
  },
  tr: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: COLORS.rule },
  trAlt: { backgroundColor: COLORS.panel },
  cell: { paddingVertical: 4, paddingHorizontal: 5 },
  // Pares rótulo/valor
  kvRow: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: COLORS.rule },
  kvLabel: { width: 120, paddingVertical: 4, paddingHorizontal: 6, color: COLORS.muted, backgroundColor: COLORS.panel },
  kvValue: { flex: 1, paddingVertical: 4, paddingHorizontal: 6, color: COLORS.ink },
  chip: {
    fontSize: 7,
    fontWeight: 600,
    paddingVertical: 1.5,
    paddingHorizontal: 5,
    borderRadius: 3,
    textAlign: "center",
  },
  placeholder: {
    backgroundColor: COLORS.panel,
    borderWidth: 0.75,
    borderColor: COLORS.rule,
    borderStyle: "dashed",
    alignItems: "center",
    justifyContent: "center",
  },
  placeholderText: { fontSize: 8, color: COLORS.subtle },
});
