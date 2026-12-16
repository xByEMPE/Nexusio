import { readFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { buildReportModel } from "../model";
import type { BladeId, RawFinding, RawMosaic, ReportLanguage, ReportRaw } from "../types";
import { guideFraction } from "./BladeGuide";
import { renderReportPdf, type ReportImages } from "./render";

const LOGO = readFileSync(path.join(process.cwd(), "public", "images", "email", "nexus-logo.png"));

function jpeg(width: number, height: number, color: { r: number; g: number; b: number }): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } }).jpeg({ quality: 70 }).toBuffer();
}

function finding(id: string, blade: BladeId | null, over: Partial<RawFinding> = {}): RawFinding {
  return {
    id,
    captureId: `cap-${id}`,
    mosaicId: null,
    typeLabelEs: "Erosión",
    typeLabelEn: "Erosion",
    severity: 3,
    widthMm: 40,
    lengthMm: 120,
    radiusM: 18.4,
    region: { type: "box", points: [[0.4, 0.4], [0.5, 0.5]] },
    notes: "Erosión en el borde de ataque",
    blade,
    face: "LE",
    capture: { previewPath: `p/${id}.jpg`, originalPath: `o/${id}.jpg`, widthPx: 1600, heightPx: 1200 },
    ...over,
  };
}

function mosaic(id: string, blade: BladeId, face: "PS" | "SS"): RawMosaic {
  return {
    id, blade, face, format: "image", path: `m/${id}.jpg`, widthPx: 2400, heightPx: 260,
    rootRowPx: 0, tipRowPx: 2400, rootAtTop: true, mmPerPx: 18, updatedAt: "2026-12-01T00:00:00Z",
  };
}

function raw(findings: RawFinding[], mosaics: RawMosaic[] = [], method?: ReportRaw["inspection"]["method"]): ReportRaw {
  return {
    inspection: {
      id: "i1", projectId: "p1", inspectedAt: "2026-12-05T15:00:00Z", pilotName: null,
      droneModel: "Matrice 4E", bladeLengthM: 40, ...(method === undefined ? {} : { method }),
    },
    park: { name: "Parque Prueba" },
    turbine: {
      name: "45", code: null, lat: 16.5353021, lon: -94.9934819,
      manufacturer: "Gamesa", model: "G80", bladeLengthM: 39,
    },
    drone: {
      name: "Matrice 4E", manufacturer: "DJI", sensor: "CMOS 4/3\"", resolutionMp: 20,
      aperture: "f/2.8 – f/11", shutter: "Mecánico", focal: "24 mm", notesEs: null, notesEn: null,
    },
    findings,
    mosaics,
    capturedBlades: [],
    translations: {},
  };
}

const opts = (lang: ReportLanguage) => ({
  lang, siteUrl: "https://nexus.test", generatedAt: new Date("2026-12-14T18:00:00Z"), reportCode: "PRUEBA-45-123456",
});

let full: Buffer;
let crop: Buffer;
let strip: Buffer;
let cover: Buffer;

beforeAll(async () => {
  [full, crop, strip, cover] = await Promise.all([
    jpeg(1600, 1200, { r: 120, g: 150, b: 180 }),
    jpeg(600, 600, { r: 180, g: 140, b: 110 }),
    jpeg(2400, 260, { r: 200, g: 205, b: 210 }),
    jpeg(1600, 1000, { r: 60, g: 80, b: 110 }),
  ]);
});

function imagesFor(r: ReportRaw, over: Partial<ReportImages> = {}): ReportImages {
  return {
    cover,
    logo: LOGO,
    damages: Object.fromEntries(r.findings.map((f) => [f.id, { full, crop }])),
    strips: Object.fromEntries(r.mosaics.map((m) => [m.id, strip])),
    ...over,
  };
}

const pageCount = async (buf: Buffer) => (await PDFDocument.load(buf)).getPageCount();

/** El PDF sin lo que cambia en cada render (fecha de creación e /ID): dos renders del mismo modelo coinciden. */
const stable = (buf: Buffer) =>
  buf.toString("latin1").replace(/\(D:[^)]*\)/g, "(D:)").replace(/\/ID \[<[0-9a-fA-F]+> <[0-9a-fA-F]+>\]/g, "/ID []");

/** 3 palas, 5 daños (A:2, B:2, C:1); tiras PS/SS en A y B, ninguna en C. */
const threeBlades = () =>
  raw(
    [
      finding("a1", "A", { severity: 5 }),
      finding("a2", "A", { severity: 2, face: "TE" }),
      finding("b1", "B", { severity: 4, face: "PS" }),
      finding("b2", "B", { severity: 3, face: "SS" }),
      finding("c1", "C", { severity: 1 }),
    ],
    [mosaic("mA-ps", "A", "PS"), mosaic("mA-ss", "A", "SS"), mosaic("mB-ps", "B", "PS"), mosaic("mB-ss", "B", "SS")],
  );

describe("renderReportPdf", () => {
  it("3 palas / 5 daños: PDF con 4 + Σ(1 + daños) + 1 páginas", async () => {
    const r = threeBlades();
    const model = buildReportModel(r, opts("es"));
    const buf = await renderReportPdf(model, imagesFor(r));
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.subarray(0, 4).toString("latin1")).toBe("%PDF");
    const expected = 4 + model.blades.reduce((n, b) => n + 1 + b.damages.length, 0) + 1;
    expect(expected).toBe(13);
    expect(await pageCount(buf)).toBe(expected);
  }, 60_000);

  it("los únicos enlaces son «Ver imagen completa» → /r/dano/{id}", async () => {
    const r = threeBlades();
    const buf = await renderReportPdf(buildReportModel(r, opts("es")), imagesFor(r));
    const uris = [...buf.toString("latin1").matchAll(/\/URI\s*\(([^)]*)\)/g)].map((m) => m[1]).sort();
    expect(uris).toEqual(["a1", "a2", "b1", "b2", "c1"].map((id) => `https://nexus.test/r/dano/${id}`));
  }, 60_000);

  it("daños sin pala: una página de sección más sus fichas", async () => {
    const r = raw([finding("a1", "A"), finding("x1", null, { face: null })]);
    const model = buildReportModel(r, opts("es"));
    expect(model.blades.map((b) => b.blade)).toEqual(["A", null]);
    const buf = await renderReportPdf(model, imagesFor(r, { cover: null }));
    expect(await pageCount(buf)).toBe(4 + (1 + 1) + (1 + 1) + 1);
  }, 60_000);

  it("0 daños confirmados: genera portada, resumen, glosario, introducción y recomendaciones", async () => {
    const r = raw([]);
    const model = buildReportModel(r, opts("es"));
    const buf = await renderReportPdf(model, imagesFor(r, { cover: null }));
    expect(buf.subarray(0, 4).toString("latin1")).toBe("%PDF");
    expect(await pageCount(buf)).toBe(5);
  }, 60_000);

  it("pala fotografiada limpia, sin tira: tiene su página de sección (y cuenta en la portada)", async () => {
    const r = { ...raw([]), capturedBlades: ["B" as const] };
    const model = buildReportModel(r, opts("es"));
    expect(model.bladesInspected).toEqual(["B"]);
    const buf = await renderReportPdf(model, imagesFor(r, { cover: null }));
    expect(await pageCount(buf)).toBe(4 + 1 + 1);
  }, 60_000);

  it("daño con imágenes, medidas, radio, región y comentario nulos: genera", async () => {
    const r = raw([
      finding("n1", "A", {
        widthMm: null, lengthMm: null, radiusM: null, region: null, notes: null, capture: null, captureId: null,
      }),
    ]);
    r.drone = null;
    r.turbine = { ...r.turbine, lat: null, lon: null, bladeLengthM: null, manufacturer: null, model: null };
    r.inspection = { ...r.inspection, bladeLengthM: null };
    const model = buildReportModel(r, opts("en"));
    const buf = await renderReportPdf(model, {
      cover: null, logo: LOGO, damages: { n1: { full: null, crop: null } }, strips: {},
    });
    expect(await pageCount(buf)).toBe(4 + (1 + 1) + 1);
  }, 60_000);

  it("Single Stop, daño con radio inicio–fin: la ficha lleva la línea extra (PDF distinto, mismo número de páginas)", async () => {
    const plain = raw([finding("r1", "A")], [], "single_stop");
    const ranged = raw([finding("r1", "A", { radiusStartM: 12.3, radiusEndM: 15.8 })], [], "single_stop");
    const a = await renderReportPdf(buildReportModel(plain, opts("es")), imagesFor(plain));
    const b = await renderReportPdf(buildReportModel(ranged, opts("es")), imagesFor(ranged));
    expect(await pageCount(b)).toBe(await pageCount(a));
    expect(b.equals(a)).toBe(false);
  }, 60_000);

  it("Standard o sin método, daño con radio inicio–fin: la ficha no lleva la línea (PDF idéntico al de sin inicio–fin)", async () => {
    const plain = raw([finding("r1", "A")]);
    const a = await renderReportPdf(buildReportModel(plain, opts("es")), imagesFor(plain));
    // Control: con Single Stop la línea sí cambia el PDF, así que la comparación detecta la diferencia.
    const ss = raw([finding("r1", "A", { radiusStartM: 12.3, radiusEndM: 15.8 })], [], "single_stop");
    expect(stable(await renderReportPdf(buildReportModel(ss, opts("es")), imagesFor(ss))) === stable(a)).toBe(false);
    for (const method of ["standard", null, undefined] as const) {
      const ranged = raw([finding("r1", "A", { radiusStartM: 12.3, radiusEndM: 15.8 })], [], method);
      const b = await renderReportPdf(buildReportModel(ranged, opts("es")), imagesFor(ranged));
      expect(stable(b) === stable(a)).toBe(true);
    }
  }, 60_000);

  it("solo imagen completa (recorte null) y tira faltante: genera", async () => {
    const r = raw([finding("a1", "A")], [mosaic("mA-ps", "A", "PS")]);
    const model = buildReportModel(r, opts("es"));
    const buf = await renderReportPdf(model, imagesFor(r, { damages: { a1: { full, crop: null } }, strips: { "mA-ps": null } }));
    expect(await pageCount(buf)).toBe(4 + (1 + 1) + 1);
  }, 60_000);

  it("comentario de 3000 caracteres: la ficha ocupa una sola página (la tabla conserva el texto completo)", async () => {
    const long = "Fisura en la unión adhesiva con desprendimiento. ".repeat(60);
    // Severidad 1 → es la última ficha; si se partiera, quedaría una página sin enlace entre dos con enlace.
    const r = raw([finding("a1", "A", { severity: 5 }), finding("a2", "A", { severity: 1, notes: long })]);
    const model = buildReportModel(r, opts("es"));
    const buf = await renderReportPdf(model, imagesFor(r, { cover: null }));
    const annots = (await PDFDocument.load(buf)).getPages().map((p) => p.node.Annots()?.size() ?? 0);
    expect(annots.slice(-3)).toEqual([1, 1, 0]);
    expect(annots.filter((n) => n > 0)).toHaveLength(2);
  }, 60_000);

  it("comentario de 3000 caracteres: páginas = 4 + páginas de tabla + 1 por daño + 1", async () => {
    // La tabla conserva el texto completo (≈80 líneas) y sigue en otra página; las fichas no se parten.
    const long = "palabra ".repeat(375);
    const r = raw([finding("a0", "A", { severity: 5 }), finding("a1", "A", { severity: 1, notes: long })]);
    const model = buildReportModel(r, opts("es"));
    const buf = await renderReportPdf(model, imagesFor(r, { cover: null }));
    const annots = (await PDFDocument.load(buf)).getPages().map((p) => p.node.Annots()?.size() ?? 0);
    const firstSheet = annots.findIndex((n) => n > 0);
    const tablePages = firstSheet - 4;
    expect(tablePages).toBeGreaterThanOrEqual(2);
    expect(annots.length).toBe(4 + tablePages + 2 + 1);
    expect(annots.slice(firstSheet)).toEqual([1, 1, 0]);
  }, 60_000);

  it("token de 300 caracteres y 40 saltos de línea: genera", async () => {
    const token = "ABCDEFGHIJ".repeat(30);
    const r = raw([
      finding("t1", "A", { notes: token, typeLabelEs: token }),
      finding("t2", "B", { notes: Array.from({ length: 41 }, (_, i) => `línea ${i}`).join("\r\n") }),
    ]);
    r.park = { name: `Parque ${token}` };
    r.turbine = { ...r.turbine, name: token, model: token };
    const model = buildReportModel(r, opts("es"));
    const buf = await renderReportPdf(model, imagesFor(r));
    expect(buf.subarray(0, 4).toString("latin1")).toBe("%PDF");
    const annots = (await PDFDocument.load(buf)).getPages().map((p) => p.node.Annots()?.size() ?? 0);
    expect(annots.filter((n) => n > 0)).toHaveLength(2);
    expect(annots.at(-1)).toBe(0);
  }, 60_000);

  it("buffers que no son JPEG/PNG: marcador, sin lanzar", async () => {
    const r = raw([finding("a1", "A")], [mosaic("mA-ps", "A", "PS")]);
    const junk = Buffer.from("<html>error 404</html>");
    const model = buildReportModel(r, opts("es"));
    const buf = await renderReportPdf(model, {
      cover: junk, logo: LOGO, damages: { a1: { full: junk, crop: junk } }, strips: { "mA-ps": junk },
    });
    expect(await pageCount(buf)).toBe(4 + (1 + 1) + 1);
  }, 60_000);

  it("EN y ES producen buffers distintos", async () => {
    const r = threeBlades();
    const [es, en] = await Promise.all([
      renderReportPdf(buildReportModel(r, opts("es")), imagesFor(r)),
      renderReportPdf(buildReportModel(r, opts("en")), imagesFor(r)),
    ]);
    expect(es.equals(en)).toBe(false);
    expect(await pageCount(en)).toBe(await pageCount(es));
  }, 60_000);
});

describe("guideFraction", () => {
  it("radio / longitud de pala, acotado a 0..1; sin radio o sin longitud → sin punto", () => {
    expect(guideFraction(10, 40)).toBe(0.25);
    expect(guideFraction(45, 40)).toBe(1);
    expect(guideFraction(-1, 40)).toBe(0);
    expect(guideFraction(null, 40)).toBeNull();
    expect(guideFraction(10, null)).toBeNull();
    expect(guideFraction(10, 0)).toBeNull();
  });
});
