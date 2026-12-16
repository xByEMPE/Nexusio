import ExcelJS from "exceljs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { buildReportModel } from "./model";
import type { BladeId, RawFinding, ReportLanguage, ReportRaw, XlsxCrops } from "./types";
import { renderReportXlsx } from "./xlsx";

function finding(id: string, blade: BladeId | null, over: Partial<RawFinding> = {}): RawFinding {
  return {
    id, captureId: `cap-${id}`, mosaicId: null, typeLabelEs: "Erosión", typeLabelEn: "Erosion", severity: 3,
    widthMm: 40, lengthMm: 120, radiusM: 18.4, region: null, notes: "Nota",
    blade, face: "LE", capture: null, ...over,
  };
}

function raw(findings: RawFinding[], parkName = "Parque Prueba", method?: ReportRaw["inspection"]["method"]): ReportRaw {
  return {
    inspection: {
      id: "i1", projectId: "p1", inspectedAt: "2026-12-05T15:00:00Z", pilotName: null,
      droneModel: "Matrice 4E", bladeLengthM: 40, ...(method === undefined ? {} : { method }),
    },
    park: { name: parkName },
    turbine: { name: "45", code: null, lat: 16.5353021, lon: -94.9934819, manufacturer: "Gamesa", model: "G80", bladeLengthM: 39 },
    drone: {
      name: "Matrice 4E", manufacturer: "DJI", sensor: null, resolutionMp: 20, aperture: null, shutter: null,
      focal: null, notesEs: null, notesEn: null,
    },
    findings, mosaics: [], capturedBlades: [], translations: {},
  };
}

async function render(r: ReportRaw, lang: ReportLanguage = "es", crops?: XlsxCrops) {
  const model = buildReportModel(r, {
    lang, siteUrl: "https://nexus.test", generatedAt: new Date("2026-12-14T18:00:00Z"), reportCode: "PRUEBA-45-123456",
  });
  const buf = await renderReportXlsx(model, crops);
  expect(Buffer.isBuffer(buf)).toBe(true);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb;
}

const three = () => [
  finding("f1", "A", { severity: 5, notes: "Uno" }),
  finding("f2", "A", { radiusM: null, lengthMm: null, widthMm: null, severity: 2 }),
  finding("f3", "B"),
  finding("f4", null),
];

describe("renderReportXlsx", () => {
  it("crea dos hojas con nombre por idioma y propiedades", async () => {
    const es = await render(raw(three()), "es");
    expect(es.worksheets.map((w) => w.name)).toEqual(["Resumen", "Daños"]);
    expect(es.creator).toBe("NEXUS");
    const en = await render(raw(three()), "en");
    expect(en.worksheets.map((w) => w.name)).toEqual(["Summary", "Damages"]);
  });

  it("encabezados exactos, congelados y con filtro", async () => {
    const es = (await render(raw(three()), "es")).getWorksheet("Daños")!;
    expect(es.getRow(1).values).toEqual([
      undefined, "Pala", "Nº", "Sección", "Tipo", "Categoría", "Radio (m)", "Longitudinal (mm)", "Transversal (mm)", "Comentario", "Foto", "Imagen",
    ]);
    expect(es.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(es.autoFilter).toBeTruthy();
    const en = (await render(raw(three()), "en")).getWorksheet("Damages")!;
    expect(en.getRow(1).values).toEqual([
      undefined, "Blade", "No.", "Section", "Type", "Category", "Radius (m)", "Longitudinal (mm)", "Transverse (mm)", "Comment", "Photo", "Image",
    ]);
  });

  it("una fila por daño, con pala, categoría numérica, radio y nulos vacíos", async () => {
    const ws = (await render(raw(three()))).getWorksheet("Daños")!;
    expect(ws.rowCount).toBe(1 + 4);
    const r2 = ws.getRow(2);
    expect(r2.getCell(1).value).toBe("A");
    expect(r2.getCell(2).value).toBe(1);
    expect(r2.getCell(5).value).toBe(5);
    expect(r2.getCell(6).value).toBe(18.4);
    expect(r2.getCell(6).numFmt).toBe("0.00");
    const r3 = ws.getRow(3);
    expect(r3.getCell(5).value).toBe(2);
    expect(r3.getCell(6).value).toBeNull();
    expect(r3.getCell(7).value).toBeNull();
    expect(r3.getCell(8).value).toBeNull();
    expect(ws.getRow(5).getCell(1).value).toBe("Sin pala");
    const en = (await render(raw(three()), "en")).getWorksheet("Damages")!;
    expect(en.getRow(5).getCell(1).value).toBe("No blade");
  });

  it("sin daños con inicio y fin: el Excel no cambia (sin columna extra)", async () => {
    const ws = (await render(raw(three()))).getWorksheet("Daños")!;
    expect(ws.getRow(1).cellCount).toBe(11);
    expect(ws.columnCount).toBe(11);
  });

  it("Single Stop con inicio y fin: columna «Radio inicio–fin» con un decimal solo en los daños que lo traen", async () => {
    const list = [finding("f1", "A", { radiusStartM: 12.34, radiusEndM: 15.8 }), finding("f2", "A", { severity: 2 })];
    const es = (await render(raw(list, "Parque Prueba", "single_stop"), "es")).getWorksheet("Daños")!;
    expect(es.getCell(1, 12).value).toBe("Radio inicio–fin (m)");
    expect(es.getRow(2).getCell(12).value).toBe("12.3–15.8");
    expect(es.getRow(3).getCell(12).value).toBeNull();
    expect(es.getRow(2).getCell(11).value).toMatchObject({ hyperlink: "https://nexus.test/r/dano/f1" });
    expect(es.autoFilter).toBe("A1:L1");
    const en = (await render(raw(list, "Parque Prueba", "single_stop"), "en")).getWorksheet("Damages")!;
    expect(en.getCell(1, 12).value).toBe("Radius start–end (m)");
    // Solo uno de los dos: no hay línea.
    const half = (await render(raw([finding("f1", "A", { radiusStartM: 3, radiusEndM: null })], "Parque Prueba", "single_stop")))
      .getWorksheet("Daños")!;
    expect(half.columnCount).toBe(11);
  });

  it("Standard o sin método, aunque los daños traigan inicio y fin: 11 columnas, igual que sin ellos", async () => {
    const ranged = [finding("f1", "A", { radiusStartM: 12.34, radiusEndM: 15.8 }), finding("f2", "B", { radiusStartM: 3, radiusEndM: 4 })];
    const plain = [finding("f1", "A"), finding("f2", "B")];
    const cells = (ws: ExcelJS.Worksheet) => {
      const out: unknown[] = [];
      ws.eachRow({ includeEmpty: true }, (row) => out.push(row.values));
      return out;
    };
    const expected = cells((await render(raw(plain))).getWorksheet("Daños")!);
    for (const method of ["standard", null, undefined] as const) {
      const ws = (await render(raw(ranged, "Parque Prueba", method))).getWorksheet("Daños")!;
      expect(ws.columnCount).toBe(11);
      expect(ws.getRow(1).cellCount).toBe(11);
      expect(ws.autoFilter).toBe("A1:K1");
      expect(cells(ws)).toEqual(expected);
    }
  });

  it("la celda de categoría lleva el color de severidad", async () => {
    const ws = (await render(raw(three()))).getWorksheet("Daños")!;
    const cell = ws.getRow(2).getCell(5);
    expect(cell.fill).toMatchObject({ type: "pattern", fgColor: { argb: "FFFF0000" } });
    expect(cell.font?.color?.argb).toBe("FFFFFFFF");
    // Cat 2: verde oscuro, texto blanco. Cat 3: amarillo, texto oscuro.
    expect(ws.getRow(3).getCell(5).fill).toMatchObject({ fgColor: { argb: "FF008000" } });
    expect(ws.getRow(3).getCell(5).font?.color?.argb).toBe("FFFFFFFF");
    expect(ws.getRow(4).getCell(5).fill).toMatchObject({ fgColor: { argb: "FFFFFF00" } });
    expect(ws.getRow(4).getCell(5).font?.color?.argb).toBe("FF0B0D12");
  });

  it("el resumen lista las categorías de la 5 a la 1", async () => {
    const ws = (await render(raw(three()))).getWorksheet("Resumen")!;
    const labels: string[] = [];
    ws.eachRow((row) => labels.push(String(row.getCell(1).value)));
    // La categoría es el número de la etiqueta, sin depender del prefijo «Cat. » ni de su posición.
    const cats = labels.filter((l) => /\d/.test(l));
    expect(cats.map((l) => /\d/.exec(l)![0])).toEqual(["5", "4", "3", "2", "1"]);
  });

  it("hipervínculo en la columna Imagen (la 11, después de la foto), azul y subrayado", async () => {
    const wsEs = (await render(raw(three()))).getWorksheet("Daños")!;
    const link = wsEs.getRow(2).getCell(11);
    expect(link.value).toMatchObject({ text: "Ver imagen completa", hyperlink: "https://nexus.test/r/dano/f1" });
    expect(link.font).toMatchObject({ underline: true, color: { argb: "FF0563C1" } });
    const wsEn = (await render(raw(three()), "en")).getWorksheet("Damages")!;
    expect(wsEn.getRow(2).getCell(11).value).toMatchObject({ text: "View full image" });
  });

  describe("columna Foto", () => {
    const jpeg = (w: number, h: number) =>
      sharp({ create: { width: w, height: h, channels: 3, background: { r: 90, g: 90, b: 90 } } }).jpeg().toBuffer();
    const crop = async (w: number, h: number) => ({ data: await jpeg(w, h), width: w, height: h });
    const images = (ws: ExcelJS.Worksheet) =>
      ws.getImages().map((i) => {
        type A = { nativeCol: number; nativeRow: number; nativeColOff: number; nativeRowOff: number };
        const r = i.range as unknown as { tl: A; br: A; editAs?: string };
        // Ancla de dos esquinas dentro de la misma celda: el tamaño sale de la distancia entre ellas (9525 EMU = 1 px).
        return {
          col: r.tl.nativeCol, row: r.tl.nativeRow, endCol: r.br.nativeCol, endRow: r.br.nativeRow, editAs: r.editAs,
          left: r.tl.nativeColOff / 9525, top: r.tl.nativeRowOff / 9525,
          width: (r.br.nativeColOff - r.tl.nativeColOff) / 9525, height: (r.br.nativeRowOff - r.tl.nativeRowOff) / 9525,
        };
      });

    it("sin recortes: celdas vacías, sin imágenes y filas de alto normal", async () => {
      const ws = (await render(raw(three()))).getWorksheet("Daños")!;
      expect(ws.getImages()).toEqual([]);
      expect(ws.getRow(2).getCell(10).value).toBeNull();
      expect(ws.getRow(2).height ?? 15).toBeLessThan(30);
    });

    it("el recorte queda incrustado en la celda Foto de la fila de su daño, anclado a la celda", async () => {
      // f3 (pala B) es la fila 4; f1 la fila 2.
      const ws = (await render(raw(three()), "es", { f3: await crop(480, 360), f1: await crop(480, 480) })).getWorksheet("Daños")!;
      const imgs = images(ws).sort((a, b) => a.row - b.row);
      expect(imgs.map((i) => [i.col, i.row])).toEqual([[9, 1], [9, 3]]);
      // «Mover y cambiar tamaño con las celdas»: solo así Excel oculta la foto al filtrar su fila.
      expect(imgs.every((i) => i.editAs === "twoCell")).toBe(true);
      // Empieza y termina dentro de su propia celda, centrada (celda de 224 x 160 px).
      expect(imgs.map((i) => [i.endCol, i.endRow])).toEqual([[9, 1], [9, 3]]);
      for (const i of imgs) {
        expect(i.left).toBeCloseTo((224 - i.width) / 2, 0);
        expect(i.top).toBeCloseTo((160 - i.height) / 2, 0);
      }
      // Todas las filas con el mismo alto, tengan foto o no: Excel no mueve el alto de fila al ordenar, y una foto
      // que cayera en una fila baja quedaría aplastada.
      for (const r of [2, 3, 4, 5]) expect(ws.getRow(r).height).toBe(120);
      expect(ws.getRow(2).getCell(10).value).toBeNull();
      // El enlace sigue en su sitio.
      expect(ws.getRow(4).getCell(11).value).toMatchObject({ hyperlink: "https://nexus.test/r/dano/f3" });
    });

    it("la imagen conserva su proporción dentro de 216 x 150 px", async () => {
      for (const [w, h] of [[480, 96], [96, 480], [480, 480], [480, 360], [100, 80]] as const) {
        const ws = (await render(raw([finding("f1", "A")]), "es", { f1: await crop(w, h) })).getWorksheet("Daños")!;
        const [img] = images(ws);
        expect(img!.width).toBeLessThanOrEqual(216.5);
        expect(img!.height).toBeLessThanOrEqual(150.5);
        expect(Math.abs(img!.width / img!.height - w / h)).toBeLessThan(0.05);
        // Llena la caja en al menos un sentido (también se amplía una miniatura pequeña).
        expect(img!.width >= 215 || img!.height >= 149).toBe(true);
      }
    });

    it("recorte que debía salir y falló (null): «Imagen no disponible», sin imagen", async () => {
      const es = (await render(raw(three()), "es", { f1: null })).getWorksheet("Daños")!;
      expect(es.getImages()).toEqual([]);
      // Sin ninguna foto en la hoja las filas quedan con su alto normal.
      expect(es.getRow(2).height ?? 15).toBeLessThan(30);
      expect(es.getRow(2).getCell(10).value).toBe("Imagen no disponible");
      expect(es.getRow(3).getCell(10).value).toBeNull();
      const en = (await render(raw(three()), "en", { f1: null })).getWorksheet("Damages")!;
      expect(en.getRow(2).getCell(10).value).toBe("Image not available");
    });

    it("el archivo con fotos se vuelve a abrir y guarda el JPEG tal cual", async () => {
      const c = await crop(480, 360);
      const wb = await render(raw([finding("f1", "A")]), "es", { f1: c });
      const id = wb.getWorksheet("Daños")!.getImages()[0]!.imageId;
      const media = wb.getImage(Number(id));
      expect(media.extension).toBe("jpeg");
      expect(Buffer.from(media.buffer as unknown as ArrayBuffer).equals(c.data)).toBe(true);
    });
  });

  it("comentario con fórmula peligrosa queda como texto literal", async () => {
    const ws = (await render(raw([finding("f1", "A", { notes: '=HYPERLINK("x")' })]))).getWorksheet("Daños")!;
    const cell = ws.getRow(2).getCell(9);
    expect(cell.type).not.toBe(ExcelJS.ValueType.Formula);
    expect(cell.formula).toBeUndefined();
    expect(String(cell.value).startsWith("'=")).toBe(true);
    for (const bad of ["+1", "-1", "@SUM(1)", "\tx", "\rx", "\u0000=cmd", "\u0001+1"]) {
      const w = (await render(raw([finding("f1", "A", { notes: bad })]))).getWorksheet("Daños")!;
      expect(String(w.getRow(2).getCell(9).value).startsWith("'")).toBe(true);
    }
  });

  it("parque que empieza con = no es fórmula, en ambas hojas", async () => {
    for (const evil of ["\u0000=cmd", "\u0001+1"]) {
      const w = await render(raw(three(), evil));
      w.eachSheet((ws) =>
        ws.eachRow((row) => row.eachCell((c) => {
          if (typeof c.value === "string") expect(/^[=+\-@\t\r]/.test(c.value)).toBe(false);
        })),
      );
      expect(String(w.getWorksheet("Resumen")!.getRow(2).getCell(2).value).startsWith("'")).toBe(true);
    }
    const wb = await render(raw(three(), "=cmd|' /C calc'!A0"));
    const summary = wb.getWorksheet("Resumen")!;
    const parkCell = summary.getRow(2).getCell(2);
    expect(summary.getRow(2).getCell(1).value).toBe("Parque eólico");
    expect(parkCell.formula).toBeUndefined();
    expect(String(parkCell.value).startsWith("'=")).toBe(true);
    wb.eachSheet((ws) =>
      ws.eachRow((row) => row.eachCell((c) => {
        expect(c.type).not.toBe(ExcelJS.ValueType.Formula);
        if (typeof c.value === "string") expect(/^[=+\-@\t\r]/.test(c.value)).toBe(false);
      })),
    );
  });

  it("conserva saltos de línea, envuelve y marca sin traducir", async () => {
    const r = raw([finding("f1", "A", { notes: "línea 1\r\nlínea 2" })]);
    const ws = (await render(r, "en")).getWorksheet("Damages")!;
    const cell = ws.getRow(2).getCell(9);
    expect(cell.value).toBe("línea 1\nlínea 2 (untranslated)");
    expect(cell.alignment?.wrapText).toBe(true);
    expect(ws.getColumn(9).width).toBeGreaterThanOrEqual(50);
  });

  it("resumen con conteos numéricos y coordenadas numéricas", async () => {
    const ws = (await render(raw(three()))).getWorksheet("Resumen")!;
    const rows = new Map<string, ExcelJS.CellValue[]>();
    ws.eachRow((row) => rows.set(String(row.getCell(1).value), row.values as ExcelJS.CellValue[]));
    expect(rows.get("ID de reporte")![2]).toBe("PRUEBA-45-123456");
    expect(rows.get("Total de daños")![2]).toBe(4);
    expect(rows.get("Cat. 5 · Crítico")![2]).toBe(1);
    expect(rows.get("Cat. 1 · Estético")![2]).toBe(0);
    expect(rows.get("Pala A")![2]).toBe(2);
    expect(rows.get("Coordenadas")![2]).toBeCloseTo(16.535302, 5);
    expect(rows.get("Coordenadas")![3]).toBeCloseTo(-94.993482, 5);
    expect(rows.get("Fecha de inspección")![2]).toBe("05/12/2026");
    expect(rows.get("Dron")![2]).toBe("DJI Matrice 4E");
    // La fecha de generación va con su propio nombre: «Fecha del reporte» es la de inspección en el PDF.
    expect(rows.get("Fecha de generación")![2]).toBe("14/12/2026");
    expect(rows.has("Fecha del reporte")).toBe(false);
  });

  it("resumen en inglés: «Generation date» para la fecha de generación", async () => {
    const ws = (await render(raw(three()), "en")).getWorksheet("Summary")!;
    const labels: string[] = [];
    ws.eachRow((row) => labels.push(String(row.getCell(1).value)));
    expect(labels).toContain("Generation date");
    expect(labels).toContain("Inspection date");
    expect(labels).not.toContain("Report date");
  });

  it("0 daños: hojas válidas, solo encabezado", async () => {
    const wb = await render(raw([]));
    expect(wb.getWorksheet("Daños")!.rowCount).toBe(1);
    expect(wb.getWorksheet("Resumen")).toBeTruthy();
  });
});
