import { Text, View } from "@react-pdf/renderer";
import { SEVERITY_COLORS, fill } from "../../i18n";
import { COLORS, onSeverity, s } from "../theme";
import type { SectionProps } from "../types";

/** De la más crítica a la más leve. */
export const GLOSSARY_CATEGORIES = [5, 4, 3, 2, 1] as const;

export function Glossary({ t }: Pick<SectionProps, "t">) {
  const g = t.glossary;
  return (
    <View>
      <Text style={s.h1}>{g.title}</Text>

      <Text style={s.h2}>{g.termsTitle}</Text>
      <View style={s.th}>
        <Text style={[s.cell, { width: 140 }]}>{g.termHeader}</Text>
        <Text style={[s.cell, { flex: 1 }]}>{g.definitionHeader}</Text>
      </View>
      {g.terms.map((term, i) => (
        <View key={term.term} style={[s.tr, i % 2 === 1 ? s.trAlt : {}]} wrap={false}>
          <Text style={[s.cell, s.bold, { width: 140, color: COLORS.ink }]}>{term.term}</Text>
          <Text style={[s.cell, { flex: 1 }]}>{term.definition}</Text>
        </View>
      ))}

      <Text style={[s.h2, { marginTop: 18 }]}>{g.categoriesTitle}</Text>
      <View style={s.th}>
        <Text style={[s.cell, { width: 90 }]}>{g.severityHeader}</Text>
        <Text style={[s.cell, { flex: 1 }]}>{g.descriptionHeader}</Text>
        <Text style={[s.cell, { flex: 1.1 }]}>{g.actionHeader}</Text>
      </View>
      {GLOSSARY_CATEGORIES.map((n, i) => (
        <View key={n} style={[s.tr, i % 2 === 1 ? s.trAlt : {}]} wrap={false}>
          <View style={[s.cell, { width: 90 }]}>
            <Text style={[s.chip, { backgroundColor: SEVERITY_COLORS[n], color: onSeverity(n), alignSelf: "flex-start" }]}>
              {fill(t.labels.category, { cat: n })}
            </Text>
            <Text style={{ fontSize: 7.5, color: COLORS.muted, marginTop: 2 }}>{t.categories[n].name}</Text>
          </View>
          <Text style={[s.cell, { flex: 1 }]}>{t.categories[n].description}</Text>
          <Text style={[s.cell, { flex: 1.1 }]}>{t.categories[n].action}</Text>
        </View>
      ))}
    </View>
  );
}
