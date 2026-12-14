import type { ReportText } from "../i18n";
import type { ReportModel } from "../types";

/** Imágenes ya procesadas (JPEG; logo PNG). Claves: `findingId` y `mosaic.id`. */
export type ReportImages = {
  cover: Buffer | null;
  logo: Buffer;
  damages: Record<string, { full: Buffer | null; crop: Buffer | null }>;
  strips: Record<string, Buffer | null>;
};

export type SectionProps = { model: ReportModel; t: ReportText };
