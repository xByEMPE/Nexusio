import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import { buildReportModel } from "@/lib/reports/model";
import type { BladeSection, DamageEntry, Face, RawFinding, RawMosaic, ReportRaw } from "@/lib/reports/types";
import { buildReportImages, mediaSource, mosaicBand, stripMarkers } from "./build-images";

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
  widthMm: null, lengthMm: null, radiusM: 10, region: null, notes: null, updatedAt: "2026-12-01T00:00:00Z",
  blade: "A", face: "LE", capture: null, ...p,
});

function raw(findings: RawFinding[], mosaics: RawMosaic[] = []): ReportRaw {
  return {
    inspection: { id: "i1", projectId: "p1", inspectedAt: "2026-12-05T15:00:00Z", pilotName: null, droneModel: null, bladeLengthM: 40, updatedAt: "2026-12-06T00:00:00Z" },
    park: { name: "P" },
    turbine: { name: "T", code: null, lat: null, lon: null, manufacturer: null, model: null, bladeLengthM: null },
    drone: null, findings, mosaics, translations: {},
  };
}
const opts = { lang: "es" as const, siteUrl: "https://x.test", generatedAt: new Date("2026-12-14T00:00:00Z"), reportCode: "R" };

describe("stripMarkers", () => {
  const section: BladeSection = {
    blade: "A",
    damages: [entry(1, "PS"), entry(2, "SS"), entry(3, "LE"), entry(4, "TE"), entry(5, null)],
    strips: [],
  };
  const numbers = (face: Face) => stripMarkers(section, face).map((m) => m.number);

  it("tira PS o SS: los de su cara más LE y TE (los bordes se ven de ambos lados)", () => {
    expect(numbers("PS")).toEqual([1, 3, 4]);
    expect(numbers("SS")).toEqual([2, 3, 4]);
  });
  it("tira sustituta LE o TE: solo los de esa cara", () => {
    expect(numbers("LE")).toEqual([3]);
    expect(numbers("TE")).toEqual([4]);
  });
  it("los daños sin cara no se marcan; el marcador lleva número, radio y cara", () => {
    expect(stripMarkers(section, "PS")[0]).toEqual({ number: 1, radiusM: 1, face: "PS" });
    for (const f of ["PS", "SS", "LE", "TE"] as Face[]) expect(numbers(f)).not.toContain(5);
  });
});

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
  });

  it("Storage sin imágenes: todo null pero con logo; sin portada en disco → cover null (Review Focus 3)", async () => {
    const pm = mosaic({ id: "ps", face: "PS" });
    const model = buildReportModel(raw([finding({ id: "f1", captureId: "c1", capture: cap("c1", "x.jpg"), region: box })], [pm]), opts);
    const out = await buildReportImages(model, async () => null);
    expect(out.damages.f1).toEqual({ full: null, crop: null });
    expect(out.strips).toEqual({ ps: null });
    expect(out.cover).toBeNull();
    expect(out.logo.subarray(1, 4).toString()).toBe("PNG");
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
    // El mosaico de la tira y el del daño se descargan una sola vez cada uno.
    expect(src.mock.calls.filter(([p]) => p === "m/ps.jpg")).toHaveLength(1);
    expect(src.mock.calls.filter(([p]) => p === "m/le.jpg")).toHaveLength(1);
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
  it("error de Storage → null", async () => {
    const d = db({ data: null, error: new Error("Object not found") });
    expect(await mediaSource(d.client)("x")).toBeNull();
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
