import { Text, View } from "@react-pdf/renderer";
import { SEVERITY_COLORS, fill } from "../../i18n";
import type { BladeSection } from "../../types";
import { DASH, comment, dimensions, estimateLines, radius, sectionTitle } from "../format";
import { Picture } from "../Picture";
import { COLORS, onSeverity, s } from "../theme";
import type { ReportImages, SectionProps } from "../types";

const STRIP_HEIGHT = 96;
/** Caracteres por línea estimados en la columna de comentario y alto máximo de una fila que no se parte. */
const COMMENT_CHARS_PER_LINE = 36;
const ATOMIC_ROW_LINES = 12;

const COLS = {
  number: { width: 24 },
  section: { width: 34 },
  type: { width: 92 },
  radius: { width: 46 },
  dims: { width: 78 },
  cat: { width: 46 },
  comment: { flex: 1 },
};

function Strip({ label, data, t }: { label: string; data: Buffer | null; t: SectionProps["t"] }) {
  return (
    <View style={{ marginBottom: 10 }} wrap={false}>
      <Text style={{ fontSize: 8, fontWeight: 600, color: COLORS.ink, marginBottom: 3 }}>{label}</Text>
      <Picture
        data={data}
        missing={t.labels.imageNotAvailable}
        style={{ height: STRIP_HEIGHT, backgroundColor: COLORS.panel }}
      />
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 2 }}>
        <Text style={s.small}>{t.labels.root}</Text>
        <Text style={s.small}>{t.labels.tip}</Text>
      </View>
    </View>
  );
}

export function Blade({
  section,
  index,
  t,
  strips,
}: Pick<SectionProps, "t"> & { section: BladeSection; index: number; strips: ReportImages["strips"] }) {
  const l = t.labels;
  return (
    <View>
      <Text style={s.eyebrow}>{t.blade.sectionTitle}</Text>
      <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", marginBottom: 12 }}>
        <Text style={[s.h1, { marginBottom: 0 }]}>{sectionTitle(section, index, t)}</Text>
        <Text style={{ fontSize: 9, color: COLORS.muted }}>
          {fill(t.blade.damagesDetected, { count: section.damages.length })}
        </Text>
      </View>

      {section.blade !== null ? (
        section.strips.length > 0 ? (
          section.strips.map((st) => (
            <Strip
              key={st.mosaic.id}
              label={fill(t.blade.reconstruction, { face: t.faces[st.face] })}
              data={strips[st.mosaic.id] ?? null}
              t={t}
            />
          ))
        ) : (
          <Text style={[s.p, { color: COLORS.muted }]}>{t.blade.noReconstruction}</Text>
        )
      ) : null}

      <Text style={[s.h2, { marginTop: 4 }]}>{t.blade.tableTitle}</Text>
      {section.damages.length === 0 ? (
        <Text style={[s.p, { color: COLORS.muted }]}>{t.blade.noDamages}</Text>
      ) : (
        <View>
          <View style={s.th} fixed>
            <Text style={[s.cell, COLS.number]}>{l.number}</Text>
            <Text style={[s.cell, COLS.section]}>{l.section}</Text>
            <Text style={[s.cell, COLS.type]}>{l.type}</Text>
            <Text style={[s.cell, COLS.radius]}>{l.radius}</Text>
            <Text style={[s.cell, COLS.dims]}>{l.dimensions}</Text>
            <Text style={[s.cell, COLS.cat]}>{l.severity}</Text>
            <Text style={[s.cell, COLS.comment]}>{l.comment}</Text>
          </View>
          {section.damages.map((d, i) => (
            // Filas normales no se parten; una fila muy alta (comentario largo) sí, o se encimaría.
            <View
              key={d.findingId}
              style={[s.tr, i % 2 === 1 ? s.trAlt : {}]}
              wrap={estimateLines(comment(d, t), COMMENT_CHARS_PER_LINE) > ATOMIC_ROW_LINES}
            >
              <Text style={[s.cell, COLS.number, s.bold, { color: COLORS.ink }]}>{d.number}</Text>
              <Text style={[s.cell, COLS.section]}>{d.face ?? DASH}</Text>
              <Text style={[s.cell, COLS.type]}>{d.typeLabel}</Text>
              <Text style={[s.cell, COLS.radius]}>{radius(d.radiusM)}</Text>
              <Text style={[s.cell, COLS.dims]}>{dimensions(d.lengthMm, d.widthMm)}</Text>
              <View style={[s.cell, COLS.cat]}>
                <Text style={[s.chip, { backgroundColor: SEVERITY_COLORS[d.severity], color: onSeverity(d.severity) }]}>
                  {fill(l.category, { cat: d.severity })}
                </Text>
              </View>
              <Text style={[s.cell, COLS.comment]}>{comment(d, t)}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}
