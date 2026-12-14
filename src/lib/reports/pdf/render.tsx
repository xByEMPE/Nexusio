import { renderToBuffer } from "@react-pdf/renderer";
import type { ReportModel } from "../types";
import { ReportDocument } from "./Document";
import { registerReportFonts } from "./theme";
import type { ReportImages } from "./types";

export type { ReportImages } from "./types";

/** PDF A4 del reporte con la tipografía de marca embebida. */
export async function renderReportPdf(model: ReportModel, images: ReportImages): Promise<Buffer> {
  registerReportFonts();
  return renderToBuffer(<ReportDocument model={model} images={images} />);
}
