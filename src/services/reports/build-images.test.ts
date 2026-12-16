import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import { buildReportModel } from "@/lib/reports/model";
import type { DamageEntry, Face, RawFinding, RawMosaic, ReportRaw } from "@/lib/reports/types";
import { buildReportCrops, buildReportImages, mediaSource, MEDIA_TIMEOUT_MS, MOSAIC_TIMEOUT_MS, mosaicBand, sharedSource } from "./build-images";
import { GENERATION_BUDGET_MS } from "./get-report";

const gray = (w: number, h: number, c = 128) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: c, g: c, b: c } } }).jpeg().toBuffer();

async function pixel(buf: Buffer, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
}
const isRed = (p: number[]) => (p[0] ?? 0) > 180 && (p[1] ?? 255) < 90 && (p[2] ?? 255) < 90;

const entry = (number: number, face: Face | null): DamageEntry =>
  ({ number, face, radiusM: number, findingId: `f${number}` }) as unknown as DamageEntry;

const mosaic = (p: Partial<RawMosaic> & { id: string }): RawMosaic => ({
  blade: "A", face: "PS", format: "image", path: `m/${p.id}.jpg`, widthPx: 200, heightPx: 4000,
  rootRowPx: null, tipRowPx: null, rootAtTop: true, mmPerPx: null, updatedAt: "2026-12-01T00:00:00Z", ...p,
});

const finding = (p: Partial<RawFinding> & { id: string }): RawFinding => ({
  captureId: null, mosaicId: null, typeLabelEs: "Erosión", typeLabelEn: "Erosion", severity: 3,
  widthMm: null, lengthMm: null, radiusM: 10, region: null, notes: null,
  blade: "A", face: "LE", capture: null, ...p,
});

function raw(findings: RawFinding[], mosaics: RawMosaic[] = []): ReportRaw {
  return {
    inspection: { id: "i1", projectId: "p1", inspectedAt: "2026-12-05T15:00:00Z", pilotName: null, droneModel: null, bladeLengthM: 40 },
    park: { name: "P" },
    turbine: { name: "T", code: null, lat: null, lon: null, manufacturer: null, model: null, bladeLengthM: null },
    drone: null, findings, mosaics, capturedBlades: [], translations: {},
  };
}
const opts = { lang: "es" as const, siteUrl: "https://x.test", generatedAt: new Date("2026-12-14T00:00:00Z"), reportCode: "R" };

describe("mosaicBand", () => {
  const region = { type: "box" as const, points: [[0.25, 0.5], [0.75, 0.51]] as [number, number][] };

  it("franja de ±2 m alrededor del daño (mm_per_px) con el contorno en rojo", async () => {
    // 10 mm/px → 100 px por metro → ±200 px. Daño en y 2000..2040 → franja 1800..2240 (alto 440).
    const m = mosaic({ id: "m1", mmPerPx: 10 });
    const out = await mosaicBand(async () => gray(200, 4000), m, region, 40);
    const meta = await sharp(out!).metadata();
    expect([meta.width, meta.height]).toEqual([200, 440]);
    expect(isRed(await pixel(out!, 100, 200))).toBe(true); // borde superior de la caja (y=2000-1800)
    expect(isRed(await pixel(out!, 100, 100))).toBe(false);
  });

  it("franja larga: lado mayor <= 1280 (como la imagen completa de una foto)", async () => {
    // 1 mm/px -> ±2000 px: toda la tira 200x4000 -> 64x1280.
    const out = await mosaicBand(async () => gray(200, 4000), mosaic({ id: "m1", mmPerPx: 1 }), region, 40);
    const meta = await sharp(out!).metadata();
    expect([meta.width, meta.height]).toEqual([64, 1280]);
  });

  it("sin mm_per_px usa la calibración raíz-punta y la longitud de pala", async () => {
    // 4000 filas para 40 m → 100 px/m, igual que arriba.
    const m = mosaic({ id: "m1", rootRowPx: 0, tipRowPx: 4000 });
    const out = await mosaicBand(async () => gray(200, 4000), m, region, 40);
    expect((await sharp(out!).metadata()).height).toBe(440);
  });

  it("DZI, región nula o imagen ausente → null", async () => {
    expect(await mosaicBand(async () => gray(200, 4000), mosaic({ id: "m", format: "dzi", path: "m.dzi" }), region, 40)).toBeNull();
    expect(await mosaicBand(async () => gray(200, 4000), mosaic({ id: "m" }), null, 40)).toBeNull();
    expect(await mosaicBand(async () => null, mosaic({ id: "m" }), region, 40)).toBeNull();
    expect(await mosaicBand(async () => { throw new Error("404"); }, mosaic({ id: "m" }), region, 40)).toBeNull();
  });
});

describe("buildReportImages", () => {
  const box = { type: "box" as const, points: [[0.4, 0.4], [0.45, 0.45]] as [number, number][] };
  const cap = (id: string, preview: string | null) => ({
    previewPath: preview, originalPath: `o/${id}/original.jpg`, widthPx: 4000, heightPx: 3000,
  });

  it("usa la vista previa (una sola descarga por daño); sin vista previa, el original; sin región no hay recorte", async () => {
    const requested: string[] = [];
    const img = await gray(1200, 900);
    const src = vi.fn(async (path: string) => {
      requested.push(path);
      return img;
    });
    const model = buildReportModel(raw([
      finding({ id: "f1", captureId: "c1", capture: cap("c1", "o/c1/preview.jpg"), region: box }),
      finding({ id: "f2", captureId: "c2", capture: cap("c2", null), region: null }),
    ]), opts);
    const out = await buildReportImages(model, src);
    expect(requested.sort()).toEqual(["o/c1/preview.jpg", "o/c2/original.jpg"]);
    expect(out.damages.f1!.full).toBeInstanceOf(Buffer);
    expect(out.damages.f1!.crop).toBeInstanceOf(Buffer);
    expect(out.damages.f2!.full).toBeInstanceOf(Buffer);
    expect(out.damages.f2!.crop).toBeNull();
    // Sin región no hay recorte que esperar: no cuenta como imagen fallida.
    expect(out.missing).toBe(0);
    // Las fotos se piden como «photo» (plazo corto).
    expect(src.mock.calls.every((c) => (c as unknown[])[1] === "photo")).toBe(true);
  });

  it("missing cuenta solo las imágenes que debían salir y fallaron (no las que no tienen fuente)", async () => {
    const ok = await gray(1200, 900);
    const src = vi.fn(async (path: string) => (path.includes("roto") ? Buffer.from("no soy una imagen") : path.includes("falta") ? null : ok));
    const model = buildReportModel(raw([
      // Foto corrupta con región: completa y recorte fallan (2).
      finding({ id: "f1", captureId: "c1", capture: cap("c1", "o/roto/preview.jpg"), region: box }),
      // Foto que no está en Storage, sin región: solo la completa (1).
      finding({ id: "f2", captureId: "c2", capture: cap("c2", "o/falta/preview.jpg"), region: null }),
      // Foto bien: 0.
      finding({ id: "f3", captureId: "c3", capture: cap("c3", "o/c3/preview.jpg"), region: box }),
      // Daño sobre un mosaico que no está en el reporte, o sin región: sin fuente (0).
      finding({ id: "f4", mosaicId: "otro", region: box }),
      finding({ id: "f5", mosaicId: null, captureId: null, capture: null, region: box }),
    ]), opts);
    const out = await buildReportImages(model, src);
    expect(out.damages.f3!.full).toBeInstanceOf(Buffer);
    expect(out.missing).toBe(3);
  });

  it("Storage sin imágenes: todo null pero con logo; sin portada en disco → cover null (Review Focus 3)", async () => {
    const pm = mosaic({ id: "ps", face: "PS" });
    const model = buildReportModel(raw([finding({ id: "f1", captureId: "c1", capture: cap("c1", "x.jpg"), region: box })], [pm]), opts);
    const out = await buildReportImages(model, async () => null);
    expect(out.damages.f1).toEqual({ full: null, crop: null });
    expect(out.strips).toEqual({ ps: null });
    expect(out.cover).toBeNull();
    expect(out.logo.subarray(1, 4).toString()).toBe("PNG");
    // Completa + recorte del daño y la tira: 3 imágenes que debían salir.
    expect(out.missing).toBe(3);
  });

  it("tiras con marcadores y daños sobre reconstrucción: franja + recorte del mosaico", async () => {
    const ps = mosaic({ id: "ps", face: "PS", mmPerPx: 10 });
    const le = mosaic({ id: "le", face: "LE", mmPerPx: 10 }); // no se muestra como tira (PS ocupa el lugar)
    const ss = mosaic({ id: "ss", face: "SS", format: "dzi", path: "m/ss.dzi" });
    const src = vi.fn(async (path: string) => (path.endsWith(".jpg") ? gray(200, 4000) : null));
    const model = buildReportModel(raw([
      finding({ id: "fm", mosaicId: "le", face: "LE", region: { type: "box", points: [[0.2, 0.5], [0.8, 0.51]] } }),
      finding({ id: "fd", mosaicId: "ss", face: "SS", region: { type: "box", points: [[0.2, 0.5], [0.8, 0.51]] } }),
      finding({ id: "fx", mosaicId: "otro", face: "PS", region: { type: "box", points: [[0.2, 0.5], [0.8, 0.51]] } }),
    ], [ps, le, ss]), opts);
    const out = await buildReportImages(model, src, [ps, le, ss]);
    expect(Object.keys(out.strips).sort()).toEqual(["ps", "ss"]);
    expect(out.strips.ps).toBeInstanceOf(Buffer);
    expect(out.strips.ss).toBeNull(); // DZI sin teselas
    expect(out.damages.fm!.full).toBeInstanceOf(Buffer);
    expect(out.damages.fm!.crop).toBeInstanceOf(Buffer);
    expect(out.damages.fd).toEqual({ full: null, crop: null }); // DZI: sin franja ni recorte
    expect(out.damages.fx).toEqual({ full: null, crop: null }); // mosaico desconocido
    // El mosaico de la tira y el del daño se descargan una sola vez cada uno, como «mosaic» (plazo largo).
    expect(src.mock.calls.filter(([p]) => p === "m/ps.jpg")).toHaveLength(1);
    expect(src.mock.calls.filter(([p]) => p === "m/le.jpg")).toHaveLength(1);
    expect(src.mock.calls.filter(([p]) => p.endsWith(".jpg")).every((c) => (c as unknown[])[1] === "mosaic")).toBe(true);
    // Solo falla la tira DZI sin teselas; los daños sobre DZI o mosaico desconocido no tienen fuente.
    expect(out.missing).toBe(1);
  });

  it("DZI: el XML y cada tesela con el plazo corto de las fotos; el mosaico imagen con el largo", async () => {
    const xml = Buffer.from(
      '<?xml version="1.0"?><Image TileSize="256" Overlap="0" Format="jpg" xmlns="http://schemas.microsoft.com/deepzoom/2008"><Size Width="200" Height="400"/></Image>',
    );
    const ps = mosaic({ id: "ps", face: "PS", mmPerPx: 10 });
    const ss = mosaic({ id: "ss", face: "SS", format: "dzi", path: "m/ss.dzi", widthPx: 200, heightPx: 400 });
    // Nivel completo (200×400) en teselas de 256: 0_0 de 200×256 y 0_1 de 200×144.
    const src = vi.fn(async (p: string, _kind?: string) =>
      p.endsWith(".dzi") ? xml : p.endsWith("0_0.jpg") ? gray(200, 256) : p.endsWith("0_1.jpg") ? gray(200, 144) : gray(200, 4000),
    );
    const model = buildReportModel(raw([], [ps, ss]), opts);
    const out = await buildReportImages(model, src, [ps, ss]);
    expect(out.strips.ss).toBeInstanceOf(Buffer);
    expect(out.strips.ps).toBeInstanceOf(Buffer);
    const kindOf = (p: string) => src.mock.calls.filter(([q]) => q === p).map(([, k]) => k);
    expect(kindOf("m/ps.jpg")).toEqual(["mosaic"]);
    expect(kindOf("m/ss.dzi")).toEqual(["photo"]);
    const tiles = src.mock.calls.filter(([p]) => p.startsWith("m/ss_files/"));
    expect(tiles.map(([p]) => p)).toEqual(["m/ss_files/9/0_0.jpg", "m/ss_files/9/0_1.jpg"]);
    expect(tiles.every(([, k]) => k === "photo")).toBe(true);
  });

  it("mosaico por mosaico (sus daños y luego su tira): a lo sumo 3 mosaicos en memoria a la vez", async () => {
    // 3 palas × PS/SS: 6 tiras, cada una con un daño sobre su mosaico (orden de los daños: por id).
    const ms = (["A", "B", "C"] as const).flatMap((b) =>
      (["PS", "SS"] as const).map((f) => mosaic({ id: `${b}${f}`, blade: b, face: f, mmPerPx: 10 })),
    );
    const region = { type: "box" as const, points: [[0.2, 0.5], [0.8, 0.51]] as [number, number][] };
    const findings = ms.map((m) => finding({ id: `f${m.id}`, mosaicId: m.id, blade: m.blade, face: m.face, region }));
    const img = await gray(200, 4000);
    // La prueba decide cuándo llega cada mosaico: uno a la vez, y el siguiente solo cuando se soltó el anterior. Así
    // el orden de los eventos no depende de cuánto tarda sharp.
    const events: string[] = [];
    const pending = new Map<string, () => void>();
    const src = vi.fn(
      (p: string) =>
        new Promise<Buffer | null>((res) => {
          events.push(`load ${p}`);
          pending.set(p, () => res(img));
        }),
    );
    const until = async (what: string, cond: () => boolean) => {
      const deadline = Date.now() + 2000;
      while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1));
      if (!cond()) throw new Error(`no llegó: ${what} (eventos: ${events.join(", ")})`);
    };
    const built = buildReportImages(buildReportModel(raw(findings, ms), opts), src, ms, {
      onMosaicRelease: (p) => events.push(`release ${p}`),
    });
    for (const m of ms) {
      await until(`load ${m.path}`, () => pending.has(m.path));
      pending.get(m.path)!();
      await until(`release ${m.path}`, () => events.includes(`release ${m.path}`));
    }
    const out = await built;
    expect(Object.keys(out.strips).sort()).toEqual(ms.map((m) => m.id).sort());
    expect(Object.values(out.damages).every((d) => d.full && d.crop)).toBe(true);
    expect(out.missing).toBe(0);
    // Cada mosaico se descarga una vez y se suelta (al terminar su daño y su tira) antes de pedir el de dos más allá.
    expect(events).toEqual([
      "load m/APS.jpg", "load m/ASS.jpg",
      "release m/APS.jpg", "load m/BPS.jpg",
      "release m/ASS.jpg", "load m/BSS.jpg",
      "release m/BPS.jpg", "load m/CPS.jpg",
      "release m/BSS.jpg", "load m/CSS.jpg",
      "release m/CPS.jpg",
      "release m/CSS.jpg",
    ]);
    let resident = 0;
    let maxResident = 0;
    for (const e of events) {
      resident += e.startsWith("load") ? 1 : -1;
      maxResident = Math.max(maxResident, resident);
    }
    expect(maxResident).toBeLessThanOrEqual(3);
  });

  it("señal abortada (plazo vencido): las descargas en curso dan null al momento y las de la cola no empiezan", async () => {
    const ctrl = new AbortController();
    const src = vi.fn((_p: string, _k?: string, _s?: AbortSignal) => new Promise<Buffer | null>(() => {}));
    const pm = mosaic({ id: "ps", face: "PS" });
    const model = buildReportModel(raw(
      Array.from({ length: 6 }, (_, i) => finding({ id: `f${i}`, captureId: `c${i}`, capture: cap(`c${i}`, `o/c${i}/preview.jpg`), region: box })),
      [pm],
    ), opts);
    const built = buildReportImages(model, src, [pm], { signal: ctrl.signal });
    await new Promise((r) => setTimeout(r, 10));
    expect(src).toHaveBeenCalledTimes(3);
    // La fuente recibe la señal (para cortar la petición HTTP).
    expect(src.mock.calls[0]![2]).toBe(ctrl.signal);
    ctrl.abort();
    const out = await built;
    expect(src).toHaveBeenCalledTimes(3);
    expect(out.damages.f0).toEqual({ full: null, crop: null });
    expect(out.damages.f5).toEqual({ full: null, crop: null });
    expect(out.strips).toEqual({ ps: null });
  });

  it("señal ya abortada: no descarga nada", async () => {
    const src = vi.fn(async () => gray(10, 10));
    const model = buildReportModel(raw([finding({ id: "f1", captureId: "c1", capture: cap("c1", "x.jpg"), region: box })]), opts);
    const out = await buildReportImages(model, src, [], { signal: AbortSignal.abort() });
    expect(src).not.toHaveBeenCalled();
    expect(out.damages.f1).toEqual({ full: null, crop: null });
  });
});

describe("sharedSource", () => {
  it("una descarga por ruta mientras haya consumidores; al terminar el último suelta el buffer", async () => {
    const src = vi.fn(async (_p: string) => Buffer.from("x"));
    const s = sharedSource(src);
    s.claim("m.jpg");
    s.claim("m.jpg");
    await s.use("m.jpg", () => s.src("m.jpg"));
    await s.use("m.jpg", async () => {
      await s.src("m.jpg");
      await s.src("m.jpg");
    });
    expect(src).toHaveBeenCalledTimes(1);
    // Sin consumidores pendientes ya no se guarda: otra petición vuelve a descargar.
    await s.src("m.jpg");
    expect(src).toHaveBeenCalledTimes(2);
  });

  it("avisa una vez al soltar una ruta (al terminar su último consumidor)", async () => {
    const released: string[] = [];
    const s = sharedSource(async () => Buffer.from("x"), (p) => released.push(p));
    s.claim("m.jpg");
    s.claim("m.jpg");
    await s.use("m.jpg", () => s.src("m.jpg"));
    expect(released).toEqual([]);
    await s.use("m.jpg", () => s.src("m.jpg"));
    expect(released).toEqual(["m.jpg"]);
  });

  it("rutas sin consumidor anotado (teselas DZI) no se guardan; un consumidor que falla también libera", async () => {
    const src = vi.fn(async (_p: string) => Buffer.from("x"));
    const s = sharedSource(src);
    await s.src("t/0_0.jpg");
    await s.src("t/0_0.jpg");
    expect(src).toHaveBeenCalledTimes(2);
    s.claim("m.jpg");
    await expect(s.use("m.jpg", async () => {
      await s.src("m.jpg");
      throw new Error("sharp");
    })).rejects.toThrow("sharp");
    await s.src("m.jpg");
    expect(src.mock.calls.filter(([p]) => p === "m.jpg")).toHaveLength(2);
  });
});

describe("mediaSource", () => {
  function db(result: { data: Blob | null; error: unknown }) {
    const from = vi.fn(() => ({ download: vi.fn(async () => result) }));
    return { client: { storage: { from } } as unknown as SupabaseClient<Database>, from };
  }
  it("descarga del bucket inspection-media con el cliente de servicio", async () => {
    const d = db({ data: new Blob([Buffer.from("abc")]), error: null });
    const buf = await mediaSource(d.client)("o/p/i/captures/c/preview.jpg");
    expect(d.from).toHaveBeenCalledWith("inspection-media");
    expect(buf?.toString()).toBe("abc");
  });
  it("mosaicos con plazo más largo que las fotos (archivos grandes), ambos dentro del plazo de generación", async () => {
    expect(MEDIA_TIMEOUT_MS).toBe(15_000);
    expect(MOSAIC_TIMEOUT_MS).toBe(45_000);
    expect(MOSAIC_TIMEOUT_MS).toBeLessThan(GENERATION_BUDGET_MS);
    const slow = vi.fn(() => new Promise<{ data: Blob; error: null }>((r) => setTimeout(() => r({ data: new Blob([Buffer.from("m")]), error: null }), 60)));
    const client = { storage: { from: () => ({ download: slow }) } } as unknown as SupabaseClient<Database>;
    const media = mediaSource(client, { timeoutMs: 20, mosaicTimeoutMs: 1000 });
    expect(await media("o/p/i/c/preview.jpg", "photo")).toBeNull();
    expect((await media("o/p/i/m/strip.jpg", "mosaic"))?.toString()).toBe("m");
  });
  it("error de Storage → null", async () => {
    const d = db({ data: null, error: new Error("Object not found") });
    expect(await mediaSource(d.client)("x")).toBeNull();
  });
  it("con la señal de la generación: abortarla corta la descarga en curso y una señal ya abortada no descarga", async () => {
    const download = vi.fn((_p: string, _o: unknown, params: { signal?: AbortSignal }) =>
      new Promise((_r, reject) => params.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    const client = { storage: { from: () => ({ download }) } } as unknown as SupabaseClient<Database>;
    const media = mediaSource(client, { timeoutMs: 10_000 });
    const ctrl = new AbortController();
    const pending = media("o/p/i/c/preview.jpg", "photo", ctrl.signal);
    await new Promise((r) => setTimeout(r, 5));
    const started = Date.now();
    ctrl.abort();
    expect(await pending).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(download.mock.calls[0]![2].signal!.aborted).toBe(true);
    expect(await media("o/p/i/c/otra.jpg", "photo", ctrl.signal)).toBeNull();
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("pasa una señal de corte a Storage y, si la descarga se cuelga, devuelve null al vencer el plazo", async () => {
    const download = vi.fn((_p: string, _o: unknown, _params: { signal?: AbortSignal }) => new Promise(() => {}));
    const client = { storage: { from: () => ({ download }) } } as unknown as SupabaseClient<Database>;
    const started = Date.now();
    expect(await mediaSource(client, { timeoutMs: 30 })("o/p/i/c/preview.jpg")).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(download.mock.calls[0]![2].signal).toBeInstanceOf(AbortSignal);
  });
});

describe("buildReportCrops", () => {
  const box = { type: "box" as const, points: [[0.4, 0.4], [0.45, 0.45]] as [number, number][] };
  const cap = (id: string, preview: string | null) => ({
    previewPath: preview, originalPath: `o/${id}/original.jpg`, widthPx: 4000, heightPx: 3000,
  });

  it("daño en foto con región: recorte <= 480 px con sus medidas reales; pide solo la vista previa", async () => {
    const img = await gray(1200, 900);
    const src = vi.fn(async (_path: string) => img);
    const model = buildReportModel(raw([
      finding({ id: "f1", captureId: "c1", capture: cap("c1", "o/c1/preview.jpg"), region: box }),
    ]), opts);
    const out = await buildReportCrops(model, src);
    const crop = out.crops.f1!;
    const meta = await sharp(crop.data).metadata();
    expect(meta.format).toBe("jpeg");
    expect([crop.width, crop.height]).toEqual([meta.width, meta.height]);
    expect(Math.max(crop.width, crop.height)).toBe(480);
    expect(src.mock.calls.map((c) => c[0])).toEqual(["o/c1/preview.jpg"]);
    expect(out.missing).toBe(0);
    expect(out.failed).toEqual([]);
  });

  it("sin región, mosaico DZI o mosaico que no está en el reporte: null, no cuenta y no descarga", async () => {
    const src = vi.fn(async (_path: string) => gray(200, 4000));
    const dzi = mosaic({ id: "d1", format: "dzi", path: "m/d1.dzi" });
    const model = buildReportModel(raw([
      finding({ id: "f1", captureId: "c1", capture: cap("c1", "o/c1/preview.jpg"), region: null }),
      finding({ id: "f2", mosaicId: "d1", region: box }),
      finding({ id: "f3", mosaicId: "otro", region: box }),
    ], [dzi]), opts);
    const out = await buildReportCrops(model, src, [dzi]);
    expect(out.crops).toEqual({ f1: null, f2: null, f3: null });
    expect(out.missing).toBe(0);
    expect(out.failed).toEqual([]);
    expect(src).not.toHaveBeenCalled();
  });

  it("foto que no baja o está corrupta: null, cuenta en missing y sale en failed; las demás salen", async () => {
    const ok = await gray(1200, 900);
    const src = async (path: string) => (path.includes("roto") ? Buffer.from("no soy una imagen") : path.includes("falta") ? null : ok);
    const model = buildReportModel(raw([
      finding({ id: "f1", captureId: "c1", capture: cap("c1", "o/roto/preview.jpg"), region: box }),
      finding({ id: "f2", captureId: "c2", capture: cap("c2", "o/falta/preview.jpg"), region: box }),
      finding({ id: "f3", captureId: "c3", capture: cap("c3", "o/c3/preview.jpg"), region: box }),
    ]), opts);
    const out = await buildReportCrops(model, src);
    expect(out.crops.f1).toBeNull();
    expect(out.crops.f2).toBeNull();
    expect(out.crops.f3).not.toBeNull();
    expect(out.missing).toBe(2);
    expect(out.failed.sort()).toEqual(["f1", "f2"]);
  });

  it("dos daños sobre el mismo mosaico lo descargan una vez (plazo de mosaico); la tira y los mosaicos sin daños no se piden", async () => {
    const img = await gray(200, 4000);
    const src = vi.fn(async (_path: string, _kind?: "photo" | "mosaic") => img);
    const ps = mosaic({ id: "ps", face: "PS" });
    const ss = mosaic({ id: "ss", face: "SS" });
    const r = (y: number) => ({ type: "box" as const, points: [[0.2, y], [0.8, y + 0.01]] as [number, number][] });
    const model = buildReportModel(raw([
      finding({ id: "f1", mosaicId: "ps", face: "PS", region: r(0.2) }),
      finding({ id: "f2", mosaicId: "ps", face: "PS", region: r(0.6) }),
    ], [ps, ss]), opts);
    const released: string[] = [];
    const out = await buildReportCrops(model, src, [ps, ss], { onMosaicRelease: (p) => released.push(p) });
    expect(out.crops.f1).not.toBeNull();
    expect(out.crops.f2).not.toBeNull();
    expect(src.mock.calls).toEqual([["m/ps.jpg", "mosaic"]]);
    expect(released).toEqual(["m/ps.jpg"]);
  });

  it("con la señal ya abortada no descarga nada", async () => {
    const src = vi.fn(async (_path: string) => gray(1200, 900));
    const model = buildReportModel(raw([
      finding({ id: "f1", captureId: "c1", capture: cap("c1", "o/c1/preview.jpg"), region: box }),
    ]), opts);
    const stop = new AbortController();
    stop.abort();
    const out = await buildReportCrops(model, src, [], { signal: stop.signal });
    expect(src).not.toHaveBeenCalled();
    expect(out.crops.f1).toBeNull();
  });
});
