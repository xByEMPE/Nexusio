import { Document } from "@react-pdf/renderer";
import { REPORT_TEXT } from "../i18n";
import type { ReportModel } from "../types";
import { Blade } from "./sections/Blade";
import { Cover } from "./sections/Cover";
import { DamageSheet } from "./sections/DamageSheet";
import { Equipment } from "./sections/Equipment";
import { Glossary } from "./sections/Glossary";
import { Introduction } from "./sections/Introduction";
import { PageFrame } from "./sections/PageFrame";
import { Recommendations } from "./sections/Recommendations";
import { Summary } from "./sections/Summary";
import type { ReportImages } from "./types";
import { sanitizeModel } from "./format";

const NO_IMAGES = { full: null, crop: null };

/**
 * Portada; resumen; glosario; introducción + equipo; por sección (pala A/B/C y «sin pala»): una página con
 * tiras PS/SS y tabla (la tabla continúa si no cabe), luego una ficha por daño; recomendaciones.
 */
export function ReportDocument({ model: input, images }: { model: ReportModel; images: ReportImages }) {
  const model = sanitizeModel(input);
  const t = REPORT_TEXT[model.lang];
  const frame = { model, t, logo: images.logo };
  return (
    <Document
      title={`${t.documentTitle} · ${model.park.name} · ${model.turbine.name}`}
      author="NEXUS"
      creator="NEXUS"
      producer="NEXUS"
      subject={model.reportCode}
      language={model.lang}
    >
      <Cover model={model} t={t} logo={images.logo} cover={images.cover} />
      <PageFrame {...frame}>
        <Summary model={model} t={t} />
      </PageFrame>
      <PageFrame {...frame}>
        <Glossary t={t} />
      </PageFrame>
      <PageFrame {...frame}>
        <Introduction model={model} t={t} />
        <Equipment model={model} t={t} />
      </PageFrame>
      {model.blades.flatMap((section, index) => [
        <PageFrame key={`blade-${section.blade ?? "none"}`} {...frame}>
          <Blade section={section} index={index} t={t} strips={images.strips} />
        </PageFrame>,
        ...section.damages.map((entry) => (
          <PageFrame key={entry.findingId} {...frame}>
            <DamageSheet entry={entry} model={model} t={t} images={images.damages[entry.findingId] ?? NO_IMAGES} />
          </PageFrame>
        )),
      ])}
      <PageFrame {...frame}>
        <Recommendations t={t} />
      </PageFrame>
    </Document>
  );
}
