import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import { reportHash } from "@/lib/reports/hash";
import { renderReportPdf } from "@/lib/reports/pdf/render";
import type { ReportImages } from "@/lib/reports/pdf/types";
import type { RawFinding, ReportModel, ReportRaw, XlsxCrops } from "@/lib/reports/types";
import { buildReportCrops, buildReportImages, mediaSource, type BuiltCrops, type BuiltImages } from "./build-images";
import type { Translator } from "./deepl";
import {
  GENERATION_BUDGET_MS,
  getReport,
  LOCK_STALE_MS,
  QUEUE_WAIT_MS,
  ReportBusy,
  ReportNotFound,
  UPLOAD_TIMEOUT_MAX_MS,
  UPLOAD_TIMEOUT_MS,
  uploadTimeoutMs,
  type ReportDeps,
} from "./get-report";
import { createLimiter } from "./limiter";
import { TimeoutError } from "./timeout";

type Row = Record<string, unknown>;

/**
 * BD falsa en memoria con la forma del cliente Supabase que usan getReport y ensureTranslations
 * (select/update/upsert con eq/in/is/lt/order, maybeSingle y await directo).
 */
function fakeDb(init: { reports?: Row[]; translations?: Row[] } = {}) {
  const tables: { inspection_reports: Row[]; finding_translations: Row[]; translation_glossary: Row[] } = {
    inspection_reports: [...(init.reports ?? [])],
    finding_translations: [...(init.translations ?? [])],
    translation_glossary: [],
  };
  const reads: Record<string, number> = {};
  let seq = 0;

  function builder(table: string) {
    const rows = (tables as Record<string, Row[] | undefined>)[table];
    if (!rows) throw new Error(`tabla inesperada ${table}`);
    let op: "select" | "update" | "upsert" = "select";
    let patch: Row | Row[] = {};
    let opts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
    let returning = false;
    let orderBy: { col: string; asc: boolean } | null = null;
    const filters: ((r: Row) => boolean)[] = [];

    const exec = () => {
      const match = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "select") {
        reads[table] = (reads[table] ?? 0) + 1;
        if (orderBy) {
          const { col, asc } = orderBy;
          match.sort((x, y) => String(x[col] ?? "").localeCompare(String(y[col] ?? "")) * (asc ? 1 : -1));
        }
        return { data: match.map((r) => ({ ...r })), error: null };
      }
      if (op === "update") {
        for (const r of match) Object.assign(r, patch);
        return { data: returning ? match.map((r) => ({ ...r })) : null, error: null };
      }
      const cols = (opts.onConflict ?? "id").split(",");
      for (const p of Array.isArray(patch) ? patch : [patch]) {
        const existing = rows.find((r) => cols.every((c) => r[c] === p[c]));
        if (existing) {
          if (!opts.ignoreDuplicates) Object.assign(existing, p);
        } else if (table === "inspection_reports") {
          rows.push({
            id: `row-${++seq}`, data_hash: null, storage_path: null, report_code: null, size_bytes: null,
            generated_at: null, generated_by: null, generating_since: null, last_translate_attempt_at: null,
            untranslated_count: 0, missing_images: 0, ...p,
          });
        } else {
          rows.push({ ...p });
        }
      }
      return { data: null, error: null };
    };

    const b = {
      select() {
        if (op !== "select") returning = true;
        return b;
      },
      update(p: Row) {
        op = "update";
        patch = p;
        return b;
      },
      upsert(p: Row | Row[], o: typeof opts = {}) {
        op = "upsert";
        patch = p;
        opts = o;
        return b;
      },
      eq(c: string, v: unknown) {
        filters.push((r) => r[c] === v);
        return b;
      },
      in(c: string, vs: unknown[]) {
        filters.push((r) => vs.includes(r[c]));
        return b;
      },
      is(c: string, v: null) {
        filters.push((r) => (r[c] ?? null) === v);
        return b;
      },
      lt(c: string, v: string) {
        filters.push((r) => typeof r[c] === "string" && Date.parse(r[c] as string) < Date.parse(v));
        return b;
      },
      order(c: string, o: { ascending?: boolean } = {}) {
        orderBy = { col: c, asc: o.ascending !== false };
        return b;
      },
      maybeSingle: async () => {
        const res = exec();
        return { data: (res.data as Row[] | null)?.[0] ?? null, error: null };
      },
      then<T>(res: (v: { data: unknown; error: null }) => T, rej?: (e: unknown) => T) {
        return Promise.resolve().then(exec).then(res, rej);
      },
    };
    return b;
  }

  const db = { from: (t: string) => builder(t) } as unknown as SupabaseClient<Database>;
  return { db, tables, reads, report: () => tables.inspection_reports[0] as Row | undefined };
}

function fakeStorage(files: Record<string, Buffer> = {}) {
  const store = new Map(Object.entries(files));
  const uploads: { path: string; size: number; contentType: string }[] = [];
  return {
    store,
    uploads,
    remove: vi.fn(async (path: string) => {
      store.delete(path);
    }),
    download: vi.fn(async (path: string) => {
      const b = store.get(path);
      return b ? Buffer.from(b) : null;
    }),
    upload: vi.fn(async (path: string, buf: Buffer, contentType: string) => {
      uploads.push({ path, size: buf.length, contentType });
      store.set(path, Buffer.from(buf));
    }),
  };
}

const finding = (p: Partial<RawFinding> & { id: string }): RawFinding => ({
  captureId: "c1", mosaicId: null, typeLabelEs: "Erosión", typeLabelEn: "Erosion", severity: 3,
  widthMm: 10, lengthMm: 20, radiusM: 5,
  region: { type: "box", points: [[0.4, 0.4], [0.5, 0.5]] },
  notes: null, blade: "A", face: "LE",
  capture: { previewPath: "o/p/i1/captures/c1/preview.jpg", originalPath: "o/p/i1/captures/c1/original.jpg", widthPx: 4000, heightPx: 3000 },
  ...p,
});

const raw = (over: Partial<ReportRaw> = {}): ReportRaw => ({
  inspection: {
    id: "i1", projectId: "p1", inspectedAt: "2026-12-05T15:00:00Z", pilotName: null, droneModel: null,
    bladeLengthM: 60,
  },
  park: { name: "Parque X" },
  turbine: { name: "T 01", code: null, lat: 16.5, lon: -94.9, manufacturer: null, model: null, bladeLengthM: null },
  drone: null,
  findings: [finding({ id: "f1", notes: "Erosión leve" })],
  mosaics: [],
  capturedBlades: ["A"],
  translations: {},
  ...over,
});

const T0 = new Date("2026-12-14T18:00:00Z");
const SITE = "https://nexus.test";
/** Huella esperada: el `siteUrl` de los enlaces entra en ella. */
const hashOf = (r: ReportRaw, lang: "es" | "en", untranslated: number) => reportHash(r, lang, untranslated, { siteUrl: SITE });
/** Prefijo de las rutas de una huella: `reporte-{lang}-{huella16}-`; después va el id de 8 hex de cada generación. */
const prefixOf = (hash: string, inspection = "i1", lang = "es") => `p1/${inspection}/reporte-${lang}-${hash.slice(0, 16)}-`;
/** Ruta de una versión del reporte (huella + id de la generación), comparada por su prefijo. */
const pathOf = (hash: string, inspection = "i1", lang = "es", format = "pdf") =>
  expect.stringMatching(new RegExp(`^${prefixOf(hash, inspection, lang)}[0-9a-f]{8}\\.${format}$`));
/** Una ruta concreta de la huella de `raw()` en español (para filas y archivos preparados a mano). */
const PDF_PATH = `${prefixOf(hashOf(raw(), "es", 0))}0000abcd.pdf`;
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
const IMAGES: BuiltImages = { cover: null, logo: Buffer.from("logo"), damages: {}, strips: {}, missing: 0 };
const CROP = { data: Buffer.from("jpeg"), width: 480, height: 360 };
const CROPS: BuiltCrops = { crops: { f1: CROP }, failed: [], missing: 0 };

function setup(opts: { raw?: ReportRaw | null; db?: ReturnType<typeof fakeDb>; storage?: ReturnType<typeof fakeStorage>; translator?: Translator | null } = {}) {
  const db = opts.db ?? fakeDb();
  const storage = opts.storage ?? fakeStorage();
  let current: ReportRaw | null = opts.raw === undefined ? raw() : opts.raw;
  let clock = T0;
  let n = 0;
  let runs = 0;
  const models: ReportModel[] = [];
  const pdf = vi.fn(async (model: ReportModel, _images: ReportImages) => {
    models.push(model);
    return Buffer.from(`PDF-${++n}`);
  });
  const xlsx = vi.fn(async (model: ReportModel, _crops?: XlsxCrops) => {
    models.push(model);
    return Buffer.from(`XLSX-${++n}`);
  });
  const buildImages = vi.fn(async (): Promise<BuiltImages> => IMAGES);
  const buildCrops = vi.fn(async (..._args: Parameters<ReportDeps["buildCrops"]>): Promise<BuiltCrops> => CROPS);
  const sleep = vi.fn(async () => {});
  const deps: ReportDeps = {
    db: db.db,
    storage,
    media: async () => null,
    translator: opts.translator ?? null,
    siteUrl: SITE,
    now: () => clock,
    render: { pdf: pdf as unknown as ReportDeps["render"]["pdf"], xlsx },
    buildImages,
    buildCrops,
    // Cada inspección pedida recibe los mismos datos con su propio id.
    loadRaw: async (_db, id) => (current ? { ...structuredClone(current), inspection: { ...current.inspection, id } } : null),
    sleep,
    // Cola propia por prueba (la del proceso es compartida).
    limiter: createLimiter(1),
    // Id de cada generación: 8 hex en orden (00000001, 00000002…), determinista.
    nonce: () => (++runs).toString(16).padStart(8, "0"),
  };
  return {
    db, storage, deps, pdf, xlsx, buildImages, buildCrops, sleep, models,
    setRaw: (r: ReportRaw | null) => (current = r),
    setNow: (d: Date) => (clock = d),
  };
}

const input = (over: Partial<Parameters<typeof getReport>[0]> = {}) => ({
  inspectionId: "i1", lang: "es" as const, format: "pdf" as const, userId: "u1", ...over,
});

describe("getReport", () => {
  it("primera llamada: genera, sube a una ruta propia (huella + id de la generación) y guarda la fila", async () => {
    const s = setup();
    const out = await getReport(input(), s.deps);

    const hash = hashOf(raw(), "es", 0);
    const code = `PARQUEX-T01-${hash.slice(0, 6).toUpperCase()}`;
    expect(out.file.toString()).toBe("PDF-1");
    expect(out.contentType).toBe("application/pdf");
    expect(out.filename).toBe(`Reporte_${code}_ES.pdf`);
    expect(out.dataHash).toBe(hash);
    expect(out.projectId).toBe("p1");
    expect(s.storage.uploads).toEqual([{ path: pathOf(hash), size: 5, contentType: "application/pdf" }]);
    expect(s.db.report()).toMatchObject({
      id: out.reportId, inspection_id: "i1", project_id: "p1", language: "es", format: "pdf",
      data_hash: hash, storage_path: pathOf(hash), report_code: code, size_bytes: 5,
      generated_at: T0.toISOString(), generated_by: "u1", generating_since: null, untranslated_count: 0,
    });
    expect(s.models[0]!.reportCode).toBe(code);
    expect(s.buildImages).toHaveBeenCalledTimes(1);
  });

  it("segunda llamada con los mismos datos: no llama a render y entrega el guardado", async () => {
    const s = setup();
    await getReport(input(), s.deps);
    const again = await getReport(input({ userId: "u2" }), s.deps);
    expect(s.pdf).toHaveBeenCalledTimes(1);
    expect(again.file.toString()).toBe("PDF-1");
    expect(s.storage.uploads).toHaveLength(1);
    expect(s.db.report()!.generated_by).toBe("u1");
  });

  it("cambiar notes: regenera en la ruta de la nueva huella, apunta la fila a ella y borra la anterior", async () => {
    const s = setup();
    const first = await getReport(input(), s.deps);
    s.setRaw(raw({ findings: [finding({ id: "f1", notes: "Erosión moderada" })] }));
    const second = await getReport(input(), s.deps);
    expect(s.pdf).toHaveBeenCalledTimes(2);
    expect(second.file.toString()).toBe("PDF-2");
    expect(second.dataHash).not.toBe(first.dataHash);
    expect(s.storage.uploads.map((u) => u.path)).toEqual([pathOf(first.dataHash), pathOf(second.dataHash)]);
    expect(s.db.tables.inspection_reports).toHaveLength(1);
    expect(s.db.report()).toMatchObject({ data_hash: second.dataHash, storage_path: pathOf(second.dataHash) });
    await tick(0);
    expect(s.storage.remove).toHaveBeenCalledWith(pathOf(first.dataHash));
    expect([...s.storage.store.keys()]).toEqual([pathOf(second.dataHash)]);
  });

  it("una subida tardía de una generación vieja no cambia lo que se entrega", async () => {
    const s = setup();
    // G1: su subida no termina a tiempo (cuenta como fallida), pero llega al servidor después.
    let land!: () => void;
    s.storage.upload.mockImplementationOnce(
      (path: string, buf: Buffer) => new Promise<void>((res) => (land = () => (s.storage.store.set(path, Buffer.from(buf)), res()))),
    );
    const g1 = await getReport(input(), { ...s.deps, timeouts: { uploadMs: 20 } });
    expect(g1.file.toString()).toBe("PDF-1");
    // G2, con datos nuevos, sube y actualiza la fila.
    s.setRaw(raw({ findings: [finding({ id: "f1", notes: "Erosión moderada" })] }));
    const g2 = await getReport(input(), s.deps);
    expect(g2.file.toString()).toBe("PDF-2");
    // Llega la subida de G1: queda huérfana en su propia ruta.
    land();
    await tick(0);
    const again = await getReport(input(), s.deps);
    expect(again.file.toString()).toBe("PDF-2");
    expect(s.pdf).toHaveBeenCalledTimes(2);
    const g1Key = [...s.storage.store.keys()].find((k) => k.startsWith(prefixOf(g1.dataHash)))!;
    expect(s.storage.store.get(g1Key)?.toString()).toBe("PDF-1");
    expect(s.db.report()!.storage_path).toEqual(pathOf(g2.dataHash));
  });

  it("una subida tardía de la MISMA huella (con imágenes fallidas) no pisa la versión completa que se entrega", async () => {
    const s = setup();
    // G1: imágenes fallidas y subida que vence su plazo pero llega al servidor después.
    s.buildImages.mockResolvedValueOnce({ ...IMAGES, missing: 2 });
    let land!: () => void;
    s.storage.upload.mockImplementationOnce(
      (path: string, buf: Buffer) => new Promise<void>((res) => (land = () => (s.storage.store.set(path, Buffer.from(buf)), res()))),
    );
    const g1 = await getReport(input(), { ...s.deps, timeouts: { uploadMs: 20 } });
    expect(g1.file.toString()).toBe("PDF-1");
    // G2, mismos datos (misma huella) y todas las imágenes: sube y deja la fila con missing_images = 0.
    const g2 = await getReport(input(), s.deps);
    expect(g2.dataHash).toBe(g1.dataHash);
    expect(g2.file.toString()).toBe("PDF-2");
    expect(s.db.report()).toMatchObject({ data_hash: g2.dataHash, missing_images: 0 });
    // Llega la subida de G1: cae en su propia ruta (otro id de generación).
    land();
    await tick(0);
    const again = await getReport(input(), s.deps);
    expect(again.file.toString()).toBe("PDF-2");
    expect(s.pdf).toHaveBeenCalledTimes(2);
    const keys = [...s.storage.store.keys()].filter((k) => k.startsWith(prefixOf(g1.dataHash)));
    expect(keys).toHaveLength(2);
    expect(s.storage.store.get(s.db.report()!.storage_path as string)?.toString()).toBe("PDF-2");
  });

  it("sin nonce inyectado: cada generación lleva un id nuevo de 8 hex", async () => {
    const s = setup();
    const deps = { ...s.deps, nonce: undefined };
    s.buildImages.mockResolvedValueOnce({ ...IMAGES, missing: 1 });
    await getReport(input(), deps);
    s.setNow(new Date(T0.getTime() + 16 * 60_000));
    await getReport(input(), deps);
    const [a, b] = s.storage.uploads.map((u) => u.path);
    expect(a).toEqual(pathOf(hashOf(raw(), "es", 0)));
    expect(b).toEqual(pathOf(hashOf(raw(), "es", 0)));
    expect(a).not.toBe(b);
  });

  it("borrar el archivo anterior falla: la descarga sigue bien y se registra", async () => {
    const s = setup();
    await getReport(input(), s.deps);
    s.storage.remove.mockRejectedValueOnce(new Error("storage caído"));
    s.setRaw(raw({ findings: [finding({ id: "f1", notes: "Erosión moderada" })] }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const out = await getReport(input(), s.deps);
      expect(out.file.toString()).toBe("PDF-2");
      await tick(0);
      expect(logged.mock.calls.some(([l]) => String(l).includes("reports.previous_remove_failed"))).toBe(true);
    } finally {
      logged.mockRestore();
    }
    expect(s.db.report()!.storage_path).toEqual(pathOf(hashOf(raw({ findings: [finding({ id: "f1", notes: "Erosión moderada" })] }), "es", 0)));
  });

  it("lo guardado se lee de la ruta de la fila, nunca de una recalculada; sin ruta en la fila no hay guardado", async () => {
    const hash = hashOf(raw(), "es", 0);
    const row = (storage_path: string | null): Row => ({
      id: "row-x", inspection_id: "i1", project_id: "p1", language: "es", format: "pdf", data_hash: hash, storage_path,
      report_code: null, size_bytes: null, generated_at: T0.toISOString(), generated_by: "u0", generating_since: null,
      last_translate_attempt_at: null, untranslated_count: 0, missing_images: 0,
    });
    // Archivos en cualquier ruta que se pudiera recalcular (la fija de antes y la de la huella).
    const decoys = { "p1/i1/reporte-es.pdf": Buffer.from("PDF-fija"), [PDF_PATH]: Buffer.from("PDF-huella") };

    const a = setup({ db: fakeDb({ reports: [row("otra/ruta.pdf")] }), storage: fakeStorage({ ...decoys, "otra/ruta.pdf": Buffer.from("PDF-fila") }) });
    expect((await getReport(input(), a.deps)).file.toString()).toBe("PDF-fila");
    expect(a.storage.download).toHaveBeenCalledWith("otra/ruta.pdf");

    const b = setup({ db: fakeDb({ reports: [row(null)] }), storage: fakeStorage(decoys) });
    expect((await getReport(input(), b.deps)).file.toString()).toBe("PDF-1");
    expect(b.storage.download).not.toHaveBeenCalled();
  });

  it("dos llamadas simultáneas: render una sola vez y ambas reciben el mismo archivo (Review Focus 5)", async () => {
    const s = setup();
    const [a, b] = await Promise.all([getReport(input(), s.deps), getReport(input({ userId: "u2" }), s.deps)]);
    expect(s.pdf).toHaveBeenCalledTimes(1);
    expect(a.file.toString()).toBe("PDF-1");
    expect(b.file.equals(a.file)).toBe(true);
    expect(s.storage.uploads).toHaveLength(1);
    // La segunda esperó la promesa en memoria, no el sondeo del candado en BD.
    expect(s.sleep).not.toHaveBeenCalled();
  });

  it("el archivo guardado ya no se puede descargar: regenera", async () => {
    const s = setup();
    await getReport(input(), s.deps);
    s.storage.store.clear();
    const out = await getReport(input(), s.deps);
    expect(s.pdf).toHaveBeenCalledTimes(2);
    expect(out.file.toString()).toBe("PDF-2");
  });

  it("xlsx: construye solo los recortes, se los pasa a renderReportXlsx y guarda .xlsx con su tipo", async () => {
    const s = setup();
    const out = await getReport(input({ format: "xlsx" }), s.deps);
    expect(s.xlsx).toHaveBeenCalledTimes(1);
    expect(s.pdf).not.toHaveBeenCalled();
    expect(s.buildImages).not.toHaveBeenCalled();
    expect(s.buildCrops).toHaveBeenCalledTimes(1);
    expect(s.buildCrops.mock.calls[0]![3]?.signal).toBeInstanceOf(AbortSignal);
    expect(s.xlsx.mock.calls[0]![1]).toEqual({ f1: CROP });
    expect(s.db.report()).toMatchObject({ missing_images: 0 });
    expect(out.contentType).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(out.filename).toMatch(/^Reporte_PARQUEX-T01-[0-9A-F]{6}_ES\.xlsx$/);
    expect(s.storage.uploads[0]).toMatchObject({ path: pathOf(out.dataHash, "i1", "es", "xlsx") });
  });

  it("xlsx: al Excel le llegan los recortes hechos, null los que fallaron y nada de los daños sin foto", async () => {
    const s = setup({ raw: raw({ findings: [finding({ id: "f1" }), finding({ id: "f2" }), finding({ id: "f3", region: null })] }) });
    s.buildCrops.mockResolvedValueOnce({ crops: { f1: CROP, f2: null, f3: null }, failed: ["f2"], missing: 1 });
    await getReport(input({ format: "xlsx" }), s.deps);
    const crops = s.xlsx.mock.calls[0]![1]!;
    expect(crops).toEqual({ f1: CROP, f2: null });
    expect("f3" in crops).toBe(false);
  });

  it("xlsx: con fotos fallidas el guardado sirve antes de 15 min y se regenera después", async () => {
    const s = setup();
    s.buildCrops.mockResolvedValueOnce({ crops: { f1: null }, failed: ["f1"], missing: 1 });
    await getReport(input({ format: "xlsx" }), s.deps);
    expect(s.db.report()).toMatchObject({ missing_images: 1 });
    s.setNow(new Date(T0.getTime() + 10 * 60_000));
    expect((await getReport(input({ format: "xlsx" }), s.deps)).file.toString()).toBe("XLSX-1");
    s.setNow(new Date(T0.getTime() + 16 * 60_000));
    expect((await getReport(input({ format: "xlsx" }), s.deps)).file.toString()).toBe("XLSX-2");
    expect(s.db.report()).toMatchObject({ missing_images: 0 });
  });

  it("xlsx: vencido el plazo durante los recortes no se renderiza ni se sube nada", async () => {
    const s = setup();
    const media = vi.fn((_p: string) => new Promise<Buffer | null>((r) => setTimeout(() => r(null), 300)));
    await expect(
      getReport(input({ format: "xlsx" }), { ...s.deps, media, buildCrops: buildReportCrops, timeouts: { generationMs: 30 } }),
    ).rejects.toBeInstanceOf(TimeoutError);
    await tick(20);
    expect(s.xlsx).not.toHaveBeenCalled();
    expect(s.storage.uploads).toHaveLength(0);
  });

  it("xlsx: una foto que no baja no impide el Excel (sale con «no disponible» y queda anotada)", async () => {
    const s = setup();
    const out = await getReport(input({ format: "xlsx" }), { ...s.deps, media: async () => null, buildCrops: buildReportCrops });
    expect(out.file.toString()).toBe("XLSX-1");
    expect(s.xlsx.mock.calls[0]![1]).toEqual({ f1: null });
    expect(s.db.report()).toMatchObject({ missing_images: 1 });
  });

  it("SITE_URL con diagonales al final: el enlace nunca lleva //r/dano", async () => {
    const s = setup();
    await getReport(input(), { ...s.deps, siteUrl: "https://nexus.test//" });
    expect(s.models[0]!.blades[0]!.damages[0]!.link).toBe("https://nexus.test/r/dano/f1");
  });

  it("cambiar SITE_URL regenera (los enlaces del archivo cambian); solo la diagonal final no", async () => {
    const s = setup();
    const a = await getReport(input(), s.deps);
    const same = await getReport(input(), { ...s.deps, siteUrl: `${SITE}/` });
    expect(same.dataHash).toBe(a.dataHash);
    expect(s.pdf).toHaveBeenCalledTimes(1);
    const b = await getReport(input(), { ...s.deps, siteUrl: "https://otro.test" });
    expect(b.dataHash).not.toBe(a.dataHash);
    expect(s.pdf).toHaveBeenCalledTimes(2);
    expect(s.models[1]!.blades[0]!.damages[0]!.link).toBe("https://otro.test/r/dano/f1");
  });

  it("loadReportRaw null → ReportNotFound sin tocar Storage", async () => {
    const s = setup({ raw: null });
    await expect(getReport(input(), s.deps)).rejects.toBeInstanceOf(ReportNotFound);
    expect(s.storage.uploads).toEqual([]);
    expect(s.db.tables.inspection_reports).toEqual([]);
  });

  describe("inglés y reintento de traducción", () => {
    const enRaw = () => raw({ findings: [finding({ id: "f1", notes: "nota sin diccionario" })] });

    it("sin translator: guarda untranslated_count; a los 10 min no reintenta y a los 16 min sí", async () => {
      const s = setup({ raw: enRaw() });
      const first = await getReport(input({ lang: "en" }), s.deps);
      expect(s.db.report()).toMatchObject({ untranslated_count: 1, last_translate_attempt_at: T0.toISOString() });
      expect(first.dataHash).toBe(hashOf(enRaw(), "en", 1));
      expect(s.models[0]!.blades[0]!.damages[0]!.commentUntranslated).toBe(true);
      const glossaryReads = s.db.reads.translation_glossary ?? 0;
      expect(glossaryReads).toBe(1);

      s.setNow(new Date(T0.getTime() + 10 * 60_000));
      const at10 = await getReport(input({ lang: "en" }), s.deps);
      expect(s.db.reads.translation_glossary).toBe(glossaryReads);
      expect(s.db.report()!.last_translate_attempt_at).toBe(T0.toISOString());
      expect(at10.file.toString()).toBe("PDF-1");

      const t16 = new Date(T0.getTime() + 16 * 60_000);
      s.setNow(t16);
      const at16 = await getReport(input({ lang: "en" }), s.deps);
      expect(s.db.reads.translation_glossary).toBe(glossaryReads + 1);
      expect(s.db.report()!.last_translate_attempt_at).toBe(t16.toISOString());
      // Sigue sin traducción: misma huella, se entrega el guardado.
      expect(at16.file.toString()).toBe("PDF-1");
      expect(s.pdf).toHaveBeenCalledTimes(1);
    });

    it("DeepL caído y luego disponible: a los 10 min no se llama; a los 16 min traduce y regenera", async () => {
      let up = false;
      const translator: Translator = {
        translate: vi.fn(async (texts: string[]) => {
          if (!up) throw new Error("DeepL caído");
          return texts.map((t) => `EN:${t}`);
        }),
        syncGlossary: vi.fn(async () => "g"),
      };
      const s = setup({ raw: enRaw(), translator });
      await getReport(input({ lang: "en" }), s.deps);
      expect(translator.translate).toHaveBeenCalledTimes(1);
      expect(s.db.report()!.untranslated_count).toBe(1);

      up = true;
      s.setNow(new Date(T0.getTime() + 10 * 60_000));
      await getReport(input({ lang: "en" }), s.deps);
      expect(translator.translate).toHaveBeenCalledTimes(1);
      expect(s.pdf).toHaveBeenCalledTimes(1);

      s.setNow(new Date(T0.getTime() + 16 * 60_000));
      const out = await getReport(input({ lang: "en" }), s.deps);
      expect(translator.translate).toHaveBeenCalledTimes(2);
      expect(s.pdf).toHaveBeenCalledTimes(2);
      expect(out.file.toString()).toBe("PDF-2");
      expect(s.db.report()!.untranslated_count).toBe(0);
      expect(s.models[1]!.blades[0]!.damages[0]!.comment).toBe("EN:nota sin diccionario");
    });

    it("traducciones vigentes en BD: se usan sin llamar a DeepL cuando nada cambió", async () => {
      const translator: Translator = { translate: vi.fn(async (t: string[]) => t.map((x) => `EN:${x}`)), syncGlossary: vi.fn(async () => "g") };
      const s = setup({ raw: enRaw(), translator });
      await getReport(input({ lang: "en" }), s.deps);
      expect(translator.translate).toHaveBeenCalledTimes(1);
      s.setNow(new Date(T0.getTime() + 60 * 60_000));
      const again = await getReport(input({ lang: "en" }), s.deps);
      expect(translator.translate).toHaveBeenCalledTimes(1);
      expect(again.file.toString()).toBe("PDF-1");
      expect(s.db.report()!.last_translate_attempt_at).toBe(T0.toISOString());
    });

    it("una traducción manual nueva cambia la huella EN: regenera sin llamar a DeepL", async () => {
      const translator: Translator = { translate: vi.fn(async (t: string[]) => t.map((x) => `EN:${x}`)), syncGlossary: vi.fn(async () => "g") };
      const s = setup({ raw: enRaw(), translator });
      await getReport(input({ lang: "en" }), s.deps);
      const row = s.db.tables.finding_translations[0]!;
      row.text = "Manual text";
      row.origin = "manual";
      const out = await getReport(input({ lang: "en" }), s.deps);
      expect(translator.translate).toHaveBeenCalledTimes(1);
      expect(out.file.toString()).toBe("PDF-2");
      expect(s.models[1]!.blades[0]!.damages[0]!.comment).toBe("Manual text");
    });

    it("el español no depende de las traducciones", async () => {
      const s = setup({ raw: enRaw() });
      const out = await getReport(input(), s.deps);
      expect(out.dataHash).toBe(hashOf(enRaw(), "es", 0));
      expect(s.db.reads.finding_translations ?? 0).toBe(0);
      expect(s.db.report()!.last_translate_attempt_at).toBeNull();
    });

    it("descargas EN simultáneas (PDF y Excel): una sola llamada a DeepL", async () => {
      const translator: Translator = {
        translate: vi.fn(async (t: string[]) => t.map((x) => `EN:${x}`)),
        syncGlossary: vi.fn(async () => "g"),
      };
      const s = setup({ raw: enRaw(), translator });
      const [a, b, c] = await Promise.all([
        getReport(input({ lang: "en" }), s.deps),
        getReport(input({ lang: "en", userId: "u2" }), s.deps),
        getReport(input({ lang: "en", format: "xlsx" }), s.deps),
      ]);
      expect(translator.translate).toHaveBeenCalledTimes(1);
      expect(s.pdf).toHaveBeenCalledTimes(1);
      expect(s.xlsx).toHaveBeenCalledTimes(1);
      expect(b.file.equals(a.file)).toBe(true);
      expect(c.contentType).toMatch(/spreadsheetml/);
      // Cada formato registra su intento en su propia fila.
      expect(s.db.tables.inspection_reports.map((r) => r.last_translate_attempt_at)).toEqual([T0.toISOString(), T0.toISOString()]);
    });

    it("el intento de traducción queda registrado aunque falle la generación: DeepL no se repite antes de 15 min", async () => {
      const translator: Translator = {
        translate: vi.fn(async () => {
          throw new Error("DeepL caído");
        }),
        syncGlossary: vi.fn(async () => "g"),
      };
      const s = setup({ raw: enRaw(), translator });
      s.pdf.mockRejectedValueOnce(new Error("render roto"));
      await expect(getReport(input({ lang: "en" }), s.deps)).rejects.toThrow("render roto");
      expect(translator.translate).toHaveBeenCalledTimes(1);
      expect(s.db.report()).toMatchObject({ last_translate_attempt_at: T0.toISOString(), data_hash: null });

      // A los 5 min no hay archivo (la huella «cambió»): se genera solo con diccionario, sin DeepL.
      s.setNow(new Date(T0.getTime() + 5 * 60_000));
      const out = await getReport(input({ lang: "en" }), s.deps);
      expect(out.file.toString()).toBe("PDF-1");
      expect(translator.translate).toHaveBeenCalledTimes(1);
      expect(s.db.report()).toMatchObject({ untranslated_count: 1, last_translate_attempt_at: T0.toISOString() });

      s.setNow(new Date(T0.getTime() + 16 * 60_000));
      await getReport(input({ lang: "en" }), s.deps);
      expect(translator.translate).toHaveBeenCalledTimes(2);
    });

    it("datos cambiados dentro de los 15 min: el diccionario sí traduce la nota nueva, DeepL espera", async () => {
      const translator: Translator = {
        translate: vi.fn(async () => {
          throw new Error("DeepL caído");
        }),
        syncGlossary: vi.fn(async () => "g"),
      };
      const db = fakeDb();
      db.tables.translation_glossary.push({ source_es: "Perdida de guardapolvo", target_en: "Dust boot missing", kind: "phrase" });
      const s = setup({ raw: enRaw(), translator, db });
      await getReport(input({ lang: "en" }), s.deps);
      expect(s.db.report()!.untranslated_count).toBe(1);

      s.setNow(new Date(T0.getTime() + 5 * 60_000));
      s.setRaw(raw({ findings: [finding({ id: "f1", notes: "nota sin diccionario" }), finding({ id: "f2", notes: "Pérdida de guardapolvo" })] }));
      await getReport(input({ lang: "en" }), s.deps);
      expect(translator.translate).toHaveBeenCalledTimes(1);
      const f2 = s.models[1]!.blades[0]!.damages.find((d) => d.findingId === "f2")!;
      expect(f2.comment).toBe("Dust boot missing");
      expect(s.db.report()).toMatchObject({ untranslated_count: 1, last_translate_attempt_at: T0.toISOString() });
    });
  });

  describe("candado en BD", () => {
    const fresh = (over: Row = {}): Row => ({
      id: "row-x", inspection_id: "i1", project_id: "p1", language: "es", format: "pdf", data_hash: null,
      storage_path: null, report_code: null, size_bytes: null, generated_at: null, generated_by: null,
      generating_since: new Date(T0.getTime() - 5_000).toISOString(), last_translate_attempt_at: null,
      untranslated_count: 0, ...over,
    });

    it("otro proceso genera: espera en intervalos de 1 s y entrega su archivo sin render", async () => {
      const db = fakeDb({ reports: [fresh()] });
      const s = setup({ db });
      const hash = hashOf(raw(), "es", 0);
      s.sleep.mockImplementation(async () => {
        if (s.sleep.mock.calls.length === 3) {
          Object.assign(db.report()!, { data_hash: hash, storage_path: PDF_PATH, generating_since: null });
          s.storage.store.set(PDF_PATH, Buffer.from("PDF-otro"));
        }
      });
      const out = await getReport(input(), s.deps);
      expect(out.file.toString()).toBe("PDF-otro");
      expect(s.pdf).not.toHaveBeenCalled();
      expect(s.sleep).toHaveBeenCalledTimes(3);
      expect(s.sleep).toHaveBeenCalledWith(1000);
    });

    it("candado vigente que nunca se libera: 60 esperas y ReportBusy, sin render", async () => {
      const db = fakeDb({ reports: [fresh()] });
      const s = setup({ db });
      await expect(getReport(input(), s.deps)).rejects.toBeInstanceOf(ReportBusy);
      expect(s.sleep).toHaveBeenCalledTimes(60);
      expect(s.pdf).not.toHaveBeenCalled();
      expect(db.report()!.generating_since).toBe(new Date(T0.getTime() - 5_000).toISOString());
    });

    it("candado caducado (> 120 s): lo toma y genera", async () => {
      const db = fakeDb({ reports: [fresh({ generating_since: new Date(T0.getTime() - 121_000).toISOString() })] });
      const s = setup({ db });
      const out = await getReport(input(), s.deps);
      expect(out.file.toString()).toBe("PDF-1");
      expect(s.sleep).not.toHaveBeenCalled();
      expect(db.report()!.generating_since).toBeNull();
    });

    it("render falla: libera generating_since (finally) y el candado en memoria; el siguiente intento genera", async () => {
      const s = setup();
      s.pdf.mockRejectedValueOnce(new Error("render roto"));
      await expect(getReport(input(), s.deps)).rejects.toThrow("render roto");
      expect(s.db.report()!.generating_since).toBeNull();
      expect(s.db.report()!.data_hash).toBeNull();
      expect(s.storage.uploads).toEqual([]);
      const out = await getReport(input(), s.deps);
      expect(s.pdf).toHaveBeenCalledTimes(2);
      expect(out.file.toString()).toBe("PDF-1"); // el primer intento no produjo archivo
    });

    it("la subida falla: entrega el archivo generado, no toca la fila y libera el candado; la siguiente regenera", async () => {
      const s = setup();
      s.storage.upload.mockRejectedValueOnce(new Error("storage caído"));
      const out = await getReport(input(), s.deps);
      expect(out.file.toString()).toBe("PDF-1");
      expect(out.dataHash).toBe(hashOf(raw(), "es", 0));
      expect(s.db.report()).toMatchObject({ generating_since: null, data_hash: null, storage_path: null });
      const again = await getReport(input(), s.deps);
      expect(again.file.toString()).toBe("PDF-2");
      expect(s.storage.uploads).toHaveLength(1);
      expect(s.db.report()!.data_hash).toBe(again.dataHash);
    });

    it("si liberar el candado también falla, se propaga el error original", async () => {
      const s = setup();
      s.pdf.mockRejectedValueOnce(new Error("render roto"));
      const real = s.db.db;
      const db = {
        from(t: string) {
          const b = real.from(t as "inspection_reports") as unknown as { update: (p: Row) => unknown };
          const update = b.update.bind(b);
          b.update = (p: Row) => {
            if (Object.keys(p).length === 1 && p.generating_since === null) {
              const broken = { eq: () => broken, then: (_: unknown, rej: (e: unknown) => void) => rej(new Error("red caída")) };
              return broken;
            }
            return update(p);
          };
          return b;
        },
      } as unknown as SupabaseClient<Database>;
      await expect(getReport(input(), { ...s.deps, db })).rejects.toThrow("render roto");
    });

    it("no libera un candado que ya tomó otro proceso", async () => {
      const s = setup();
      s.pdf.mockImplementationOnce(async () => {
        s.db.report()!.generating_since = "2099-01-01T00:00:00.000Z";
        throw new Error("render roto");
      });
      await expect(getReport(input(), s.deps)).rejects.toThrow("render roto");
      expect(s.db.report()!.generating_since).toBe("2099-01-01T00:00:00.000Z");
    });
  });

  describe("plazos", () => {
    it("el plazo de generación es menor que la caducidad del candado; la cola espera 25 s; la subida, 30 s", () => {
      expect(GENERATION_BUDGET_MS).toBe(90_000);
      expect(GENERATION_BUDGET_MS).toBeLessThan(LOCK_STALE_MS);
      expect(QUEUE_WAIT_MS).toBe(25_000);
      expect(UPLOAD_TIMEOUT_MS).toBe(30_000);
      expect(UPLOAD_TIMEOUT_MAX_MS).toBe(60_000);
      expect(UPLOAD_TIMEOUT_MAX_MS).toBeLessThan(GENERATION_BUDGET_MS);
    });

    it("plazo de subida según el tamaño: 30 s + 2 s por MB, como mucho 60 s", () => {
      const MB = 1024 * 1024;
      expect(uploadTimeoutMs(0)).toBe(30_000);
      expect(uploadTimeoutMs(1 * MB)).toBe(32_000);
      expect(uploadTimeoutMs(5 * MB)).toBe(40_000);
      expect(uploadTimeoutMs(15 * MB)).toBe(60_000);
      expect(uploadTimeoutMs(100 * MB)).toBe(60_000);
    });

    it("un PDF grande (10 MB) espera su subida 50 s, no 30 s", async () => {
      vi.useFakeTimers();
      try {
        const s = setup();
        s.pdf.mockResolvedValueOnce(Buffer.alloc(10 * 1024 * 1024, 1));
        s.storage.upload.mockImplementationOnce(() => new Promise<void>(() => {}));
        let settled = false;
        const p = getReport(input(), s.deps).finally(() => (settled = true));
        await vi.advanceTimersByTimeAsync(31_000);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(19_500);
        expect(settled).toBe(true);
        expect((await p).file.length).toBe(10 * 1024 * 1024);
        expect(s.db.report()).toMatchObject({ data_hash: null, storage_path: null });
      } finally {
        vi.useRealTimers();
      }
    });

    it("la subida se cuelga: entrega el archivo a tiempo, no toca la fila y suelta el hueco", async () => {
      const s = setup();
      s.storage.upload.mockImplementationOnce(() => new Promise<void>(() => {}));
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const started = Date.now();
        const out = await getReport(input(), { ...s.deps, timeouts: { uploadMs: 20, generationMs: 500 } });
        expect(Date.now() - started).toBeLessThan(400);
        expect(out.file.toString()).toBe("PDF-1");
        expect(s.db.report()).toMatchObject({ generating_since: null, data_hash: null, storage_path: null });
        expect(logged.mock.calls.some(([l]) => String(l).includes("reports.cache_upload_failed"))).toBe(true);
      } finally {
        logged.mockRestore();
      }
      // El hueco quedó libre: otra inspección no espera en la cola.
      const other = await getReport(input({ inspectionId: "i2" }), { ...s.deps, timeouts: { queueMs: 10 } });
      expect(other.file.toString()).toBe("PDF-2");
    });

    it("vence el plazo a mitad de las imágenes: no empieza las descargas en cola, no renderiza y suelta el hueco enseguida", async () => {
      const findings = Array.from({ length: 9 }, (_, i) =>
        finding({
          id: `f${i}`, captureId: `c${i}`,
          capture: { previewPath: `o/c${i}/preview.jpg`, originalPath: `o/c${i}/original.jpg`, widthPx: 4000, heightPx: 3000 },
        }),
      );
      const s = setup({ raw: raw({ findings }) });
      // Cada descarga tarda lo que su propio plazo por imagen (aquí 300 ms) y termina en null.
      const media = vi.fn((_p: string) => new Promise<Buffer | null>((r) => setTimeout(() => r(null), 300)));
      await expect(
        getReport(input(), { ...s.deps, media, buildImages: buildReportImages, timeouts: { generationMs: 30 } }),
      ).rejects.toBeInstanceOf(TimeoutError);
      // Hueco libre poco después del plazo, no tras 3 rondas de 300 ms.
      const other = await getReport(input({ inspectionId: "i2" }), { ...s.deps, timeouts: { queueMs: 100 } });
      expect(other.file.toString()).toBe("PDF-1");
      // Solo las 3 primeras descargas (CONCURRENCY) llegaron a empezar; el render del reporte vencido no corrió.
      expect(media).toHaveBeenCalledTimes(3);
      expect(s.pdf).toHaveBeenCalledTimes(1);
    });

    it("una descarga de imagen que se cuelga: la generación termina con la imagen en null", async () => {
      const s = setup();
      const hanging = {
        storage: { from: () => ({ download: () => new Promise(() => {}) }) },
      } as unknown as SupabaseClient<Database>;
      let seen: ReportImages | null = null;
      const out = await getReport(input(), {
        ...s.deps,
        media: mediaSource(hanging, { timeoutMs: 20 }),
        buildImages: buildReportImages,
        render: {
          ...s.deps.render,
          pdf: async (_m, images) => {
            seen = images;
            return Buffer.from("PDF-img");
          },
        },
      });
      expect(out.file.toString()).toBe("PDF-img");
      expect(seen!.damages.f1).toEqual({ full: null, crop: null });
      expect(s.db.report()!.generating_since).toBeNull();
    });

    it("el reporte guardado no baja a tiempo: cuenta como ausente y se regenera", async () => {
      const s = setup();
      await getReport(input(), s.deps);
      s.storage.download.mockImplementation(() => new Promise(() => {}));
      const out = await getReport(input(), { ...s.deps, timeouts: { downloadMs: 20 } });
      expect(out.file.toString()).toBe("PDF-2");
      expect(s.pdf).toHaveBeenCalledTimes(2);
    });

    it("la generación pasa de su plazo: falla, libera el candado y nunca sube el archivo tardío", async () => {
      const s = setup();
      s.pdf.mockImplementationOnce(async () => {
        await new Promise((r) => setTimeout(r, 80));
        return Buffer.from("PDF-tarde");
      });
      await expect(getReport(input(), { ...s.deps, timeouts: { generationMs: 20 } })).rejects.toBeInstanceOf(TimeoutError);
      expect(s.db.report()!.generating_since).toBeNull();
      await new Promise((r) => setTimeout(r, 120));
      expect(s.storage.uploads).toEqual([]);
      expect(s.db.report()!.data_hash).toBeNull();
    });

    it("al terminar, si otro proceso ya tomó el candado: entrega el archivo pero no toca la fila", async () => {
      const s = setup();
      s.pdf.mockImplementationOnce(async () => {
        s.db.report()!.generating_since = "2099-01-01T00:00:00.000Z";
        return Buffer.from("PDF-mio");
      });
      const out = await getReport(input(), s.deps);
      expect(out.file.toString()).toBe("PDF-mio");
      expect(s.db.report()).toMatchObject({ generating_since: "2099-01-01T00:00:00.000Z", data_hash: null });
    });
  });

  describe("imágenes fallidas (missing_images)", () => {
    it("una imagen que falla deja missing_images > 0; un daño sin fuente de imagen no cuenta", async () => {
      const s = setup({
        raw: raw({ findings: [finding({ id: "f1" }), finding({ id: "f2", captureId: null, capture: null, mosaicId: null })] }),
      });
      await getReport(input(), { ...s.deps, media: async () => null, buildImages: buildReportImages });
      // Completa y recorte de f1; f2 no tiene foto ni mosaico.
      expect(s.db.report()!.missing_images).toBe(2);
    });

    it("todas las imágenes bien → missing_images 0", async () => {
      const s = setup();
      await getReport(input(), s.deps);
      expect(s.db.report()!.missing_images).toBe(0);
    });

    it("con imágenes fallidas el guardado sirve antes de 15 min y se regenera después", async () => {
      const s = setup();
      s.buildImages.mockResolvedValue({ ...IMAGES, missing: 1 });
      await getReport(input(), s.deps);
      expect(s.db.report()).toMatchObject({ missing_images: 1, generated_at: T0.toISOString() });

      s.setNow(new Date(T0.getTime() + 10 * 60_000));
      expect((await getReport(input(), s.deps)).file.toString()).toBe("PDF-1");
      expect(s.pdf).toHaveBeenCalledTimes(1);

      s.buildImages.mockResolvedValue(IMAGES);
      const t16 = new Date(T0.getTime() + 16 * 60_000);
      s.setNow(t16);
      expect((await getReport(input(), s.deps)).file.toString()).toBe("PDF-2");
      expect(s.db.report()).toMatchObject({ missing_images: 0, generated_at: t16.toISOString() });
      // Misma huella, otra generación: ruta nueva (otro id) y se borra la anterior.
      const [first, second] = s.storage.uploads.map((u) => u.path);
      expect([first, second]).toEqual([pathOf(hashOf(raw(), "es", 0)), pathOf(hashOf(raw(), "es", 0))]);
      expect(first).not.toBe(second);
      expect(s.db.report()!.storage_path).toBe(second);
      await tick(0);
      expect(s.storage.remove).toHaveBeenCalledWith(first);
      expect([...s.storage.store.keys()]).toEqual([second]);

      // Sin imágenes fallidas vuelve a servirse siempre el guardado.
      s.setNow(new Date(T0.getTime() + 120 * 60_000));
      expect((await getReport(input(), s.deps)).file.toString()).toBe("PDF-2");
      expect(s.pdf).toHaveBeenCalledTimes(2);
    });
  });

  describe("cola de generación del proceso (REPORTS_MAX_CONCURRENT)", () => {
    const deferred = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => (resolve = r));
      return { promise, resolve };
    };

    it("una segunda generación de otra inspección espera a que termine la primera", async () => {
      const s = setup();
      const gate = deferred();
      const events: string[] = [];
      let calls = 0;
      s.pdf.mockImplementation(async () => {
        const n = ++calls;
        events.push(`start-${n}`);
        if (n === 1) await gate.promise;
        events.push(`end-${n}`);
        return Buffer.from(`PDF-${n}`);
      });
      const a = getReport(input({ inspectionId: "i1" }), s.deps);
      const b = getReport(input({ inspectionId: "i2" }), s.deps);
      await tick(30);
      expect(events).toEqual(["start-1"]);
      gate.resolve();
      const [ra, rb] = await Promise.all([a, b]);
      expect(events).toEqual(["start-1", "end-1", "start-2", "end-2"]);
      expect([ra.file.toString(), rb.file.toString()]).toEqual(["PDF-1", "PDF-2"]);
      expect(s.storage.uploads.map((u) => u.path)).toEqual([pathOf(ra.dataHash, "i1"), pathOf(rb.dataHash, "i2")]);
    });

    it("la espera en la cola pasa del límite: ReportBusy, sin crear la fila ni tomar el candado de esa inspección", async () => {
      const s = setup();
      const gate = deferred();
      s.pdf.mockImplementationOnce(async () => {
        await gate.promise;
        return Buffer.from("PDF-1");
      });
      const a = getReport(input({ inspectionId: "i1" }), s.deps);
      await expect(getReport(input({ inspectionId: "i2" }), { ...s.deps, timeouts: { queueMs: 20 } })).rejects.toBeInstanceOf(ReportBusy);
      expect(s.db.tables.inspection_reports.filter((r) => r.inspection_id === "i2")).toEqual([]);
      gate.resolve();
      expect((await a).file.toString()).toBe("PDF-1");
      expect(s.pdf).toHaveBeenCalledTimes(1);
    });

    it("el hueco se libera cuando termina el trabajo, no cuando vence el plazo de 90 s", async () => {
      const s = setup();
      const events: string[] = [];
      let calls = 0;
      s.pdf.mockImplementation(async () => {
        const n = ++calls;
        events.push(`start-${n}`);
        if (n === 1) await tick(150);
        events.push(`end-${n}`);
        return Buffer.from(`PDF-${n}`);
      });
      await expect(getReport(input({ inspectionId: "i1" }), { ...s.deps, timeouts: { generationMs: 20 } })).rejects.toBeInstanceOf(TimeoutError);
      // El plazo venció pero el render sigue en marcha: la otra inspección espera su hueco.
      const b = getReport(input({ inspectionId: "i2" }), s.deps);
      await tick(40);
      expect(events).toEqual(["start-1"]);
      expect((await b).file.toString()).toBe("PDF-2");
      expect(events).toEqual(["start-1", "end-1", "start-2", "end-2"]);
    });

    it("una generación que falla libera el hueco al momento", async () => {
      const s = setup();
      s.pdf.mockRejectedValueOnce(new Error("render roto"));
      await expect(getReport(input({ inspectionId: "i1" }), s.deps)).rejects.toThrow("render roto");
      const out = await getReport(input({ inspectionId: "i2" }), { ...s.deps, timeouts: { queueMs: 10 } });
      expect(out.file.toString()).toBe("PDF-1");
    });

    it("el Excel (ya con fotos) espera su turno en la cola del PDF", async () => {
      const s = setup();
      const gate = deferred();
      s.pdf.mockImplementationOnce(async () => {
        await gate.promise;
        return Buffer.from("PDF-lento");
      });
      const slow = getReport(input({ inspectionId: "i1" }), s.deps);
      await tick(10);
      // Con la cola ocupada y poca espera: ocupado, sin tocar nada.
      await expect(
        getReport(input({ inspectionId: "i2", format: "xlsx" }), { ...s.deps, timeouts: { queueMs: 10 } }),
      ).rejects.toBeInstanceOf(ReportBusy);
      expect(s.buildCrops).not.toHaveBeenCalled();
      // Con espera suficiente se genera en cuanto el PDF suelta el hueco.
      const waiting = getReport(input({ inspectionId: "i2", format: "xlsx" }), s.deps);
      await tick(10);
      expect(s.xlsx).not.toHaveBeenCalled();
      gate.resolve();
      expect((await slow).file.toString()).toBe("PDF-lento");
      const x = await waiting;
      expect(x.contentType).toMatch(/spreadsheetml/);
      expect(s.db.tables.inspection_reports.find((r) => r.inspection_id === "i2")).toMatchObject({ generating_since: null, data_hash: x.dataHash });
    });

    it("un reporte guardado se entrega sin pasar por la cola", async () => {
      const s = setup();
      await getReport(input({ inspectionId: "i1" }), s.deps);
      const gate = deferred();
      s.pdf.mockImplementationOnce(async () => {
        await gate.promise;
        return Buffer.from("PDF-lento");
      });
      const slow = getReport(input({ inspectionId: "i2" }), s.deps);
      const cachedHit = await getReport(input({ inspectionId: "i1" }), { ...s.deps, timeouts: { queueMs: 10 } });
      expect(cachedHit.file.toString()).toBe("PDF-1");
      gate.resolve();
      await slow;
    });
  });

  it("imágenes no disponibles en Storage (media null): el PDF se genera igual (Review Focus 3)", async () => {
    const s = setup();
    let seen: ReportImages | null = null;
    const deps: ReportDeps = {
      ...s.deps,
      media: vi.fn(async () => null),
      buildImages: buildReportImages,
      render: {
        ...s.deps.render,
        pdf: async (model, images) => {
          seen = images;
          return renderReportPdf(model, images);
        },
      },
    };
    const out = await getReport(input(), deps);
    expect(deps.media).toHaveBeenCalled();
    expect(seen!.damages.f1).toEqual({ full: null, crop: null });
    expect(out.file.subarray(0, 5).toString()).toBe("%PDF-");
    expect(s.storage.uploads).toHaveLength(1);
  }, 30_000);
});
