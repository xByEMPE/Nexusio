import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { RawMosaic } from "@/lib/reports/types";
import {
  damageCrop, dziSource, fullImage, limit, stripImage, XLSX_CROP_MAX_PX, XLSX_CROP_QUALITY, type ImageSource,
} from "./images";

const gray = (w: number, h: number, c = 128) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: c, g: c, b: c } } })
    .jpeg()
    .toBuffer();
const serve = (buf: Buffer | null): ImageSource => async () => buf;

async function pixel(buf: Buffer, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
}
const isRed = (p: number[]) => (p[0] ?? 0) > 180 && (p[1] ?? 255) < 90 && (p[2] ?? 255) < 90;

describe("fullImage", () => {
  it("reduce 4000x3000 a 1280x960 JPEG (lado mayor <= 1280)", async () => {
    const out = await fullImage(serve(await gray(4000, 3000)), "a.jpg");
    const m = await sharp(out!).metadata();
    expect([m.width, m.height, m.format]).toEqual([1280, 960, "jpeg"]);
  });
  it("devuelve null si no hay ruta, si src da null o si los bytes están corruptos", async () => {
    expect(await fullImage(serve(await gray(10, 10)), null)).toBeNull();
    expect(await fullImage(serve(null), "a.jpg")).toBeNull();
    expect(await fullImage(serve(Buffer.from("no soy una imagen")), "a.jpg")).toBeNull();
    expect(await fullImage(async () => { throw new Error("404"); }, "a.jpg")).toBeNull();
  });
});

describe("damageCrop", () => {
  const region = { type: "box" as const, points: [[0.5, 0.5], [0.525, 0.5 + 50 / 3000]] as [number, number][] };
  it("recorta 600x600 centrado con contorno rojo (coordenadas normalizadas)", async () => {
    const out = await damageCrop(serve(await gray(4000, 3000)), "a.jpg", region, 4000, 3000);
    const m = await sharp(out!).metadata();
    expect([m.width, m.height]).toEqual([600, 600]);
    // Caja 100x50 centrada: borde superior en y=275, izquierdo en x=250 del recorte.
    expect(isRed(await pixel(out!, 300, 276))).toBe(true);
    expect(isRed(await pixel(out!, 250, 300))).toBe(true);
    expect(isRed(await pixel(out!, 300, 300))).toBe(false);
  });
  it("usa el tamaño de la imagen leída, no imgW/imgH", async () => {
    const out = await damageCrop(serve(await gray(1000, 750)), "a.jpg", region, 4000, 3000);
    const m = await sharp(out!).metadata();
    // En 1000x750 la caja mide 25x12.5 px; 3x < 600 -> 600 pero recortado a 600x600 dentro de 1000x750.
    expect([m.width, m.height]).toEqual([600, 600]);
    expect(isRed(await pixel(out!, 300, 300 - 6))).toBe(true); // borde superior de la caja (alto 12.5)
    expect(isRed(await pixel(out!, 287, 300))).toBe(true); // borde izquierdo
  });
  it("región null, imagen ausente o corrupta -> null", async () => {
    expect(await damageCrop(serve(await gray(100, 100)), "a.jpg", null, 100, 100)).toBeNull();
    expect(await damageCrop(serve(null), "a.jpg", region, 100, 100)).toBeNull();
    expect(await damageCrop(serve(Buffer.from("xx")), "a.jpg", region, 100, 100)).toBeNull();
  });
  it("caja de tamaño fraccionario .5 pegada al borde derecho no devuelve null", async () => {
    // ancho 600/3 -> 3*bw=601.5 -> w=602 (round); borde derecho de la imagen.
    const r = { type: "box" as const, points: [[1 - 200.5 / 1000, 0.4], [1, 0.45]] as [number, number][] };
    const out = await damageCrop(serve(await gray(1000, 1000)), "a.jpg", r, 1000, 1000);
    expect(out).not.toBeNull();
    const m = await sharp(out!).metadata();
    expect(m.width).toBe(602);
  });
  it("recorte grande: lado mayor <= 1000, conserva 4:4:4 (contorno rojo nítido)", async () => {
    // Caja de 1200x900 px en 4000x3000 -> recorte 3x = 3600x2700 -> reducido a 1000x750.
    const r = { type: "box" as const, points: [[0.1, 0.1], [0.4, 0.4]] as [number, number][] };
    const out = await damageCrop(serve(await gray(4000, 3000)), "a.jpg", r, 4000, 3000);
    const m = await sharp(out!).metadata();
    expect([m.width, m.height]).toEqual([1000, 750]);
    expect(m.chromaSubsampling).toBe("4:4:4");
  });
  it("recorta a los bordes en una caja pegada a la esquina", async () => {
    const r = { type: "box" as const, points: [[0, 0], [0.01, 0.01]] as [number, number][] };
    const out = await damageCrop(serve(await gray(2000, 2000)), "a.jpg", r, 2000, 2000);
    expect(out).not.toBeNull();
    const m = await sharp(out!).metadata();
    expect([m.width, m.height]).toEqual([600, 600]);
  });
  it("con maxPx 480 (Excel) el recorte se reduce a ese lado mayor y conserva el contorno rojo", async () => {
    // El mismo recorte 3600x2700 del caso grande -> 480x360.
    const r = { type: "box" as const, points: [[0.1, 0.1], [0.4, 0.4]] as [number, number][] };
    const out = await damageCrop(serve(await gray(4000, 3000)), "a.jpg", r, 4000, 3000, {
      maxPx: XLSX_CROP_MAX_PX,
      quality: XLSX_CROP_QUALITY,
    });
    const m = await sharp(out!).metadata();
    expect([m.width, m.height]).toEqual([480, 360]);
    expect(m.chromaSubsampling).toBe("4:4:4");
    // El recorte queda pegado a la esquina (0,0): el borde izquierdo de la caja (x=400 px) cae en x≈53.
    expect(isRed(await pixel(out!, 53, 100))).toBe(true);
  });
  it("daño muy alargado: con maxAspect 2 el recorte se ensancha (no queda una tira); sin él, igual que siempre", async () => {
    // Grieta vertical de 80x2400 px en 4000x3000: recorte 600x3000. Con maxAspect 2 → 1500x3000.
    const r = { type: "box" as const, points: [[0.48, 0.1], [0.5, 0.9]] as [number, number][] };
    const img = await gray(4000, 3000);
    const plain = await sharp((await damageCrop(serve(img), "a.jpg", r, 4000, 3000, { maxPx: 480 }))!).metadata();
    expect([plain.width, plain.height]).toEqual([96, 480]);
    const out = await damageCrop(serve(img), "a.jpg", r, 4000, 3000, { maxPx: 480, maxAspect: 2 });
    const m = await sharp(out!).metadata();
    expect([m.width, m.height]).toEqual([240, 480]);
    // El daño sigue centrado: su borde izquierdo (x=1920) cae en (1920-1210)*0.16 ≈ 114.
    expect(isRed(await pixel(out!, 114, 240))).toBe(true);
    // Horizontal y pegado al borde: se ensancha hasta donde da la imagen sin salirse.
    const h = { type: "box" as const, points: [[0.1, 0.0], [0.9, 0.02]] as [number, number][] };
    const wide = await sharp((await damageCrop(serve(img), "a.jpg", h, 4000, 3000, { maxPx: 480, maxAspect: 2 }))!).metadata();
    expect([wide.width, wide.height]).toEqual([480, 240]);
  });
  it("con maxPx un recorte de 600x600 también se reduce", async () => {
    const out = await damageCrop(serve(await gray(4000, 3000)), "a.jpg", region, 4000, 3000, { maxPx: 480 });
    const m = await sharp(out!).metadata();
    expect([m.width, m.height]).toEqual([480, 480]);
  });
});

const mosaic = (o: Partial<RawMosaic>): RawMosaic => ({
  id: "m", blade: "A", face: "PS", format: "image", path: "m.jpg", widthPx: null, heightPx: null,
  rootRowPx: null, tipRowPx: null, rootAtTop: null, mmPerPx: null, updatedAt: "", ...o,
});

describe("stripImage (DZI)", () => {
  it("con widthPx/heightPx nulos usa el tamaño completo del XML", async () => {
    // Imagen 3600x400 (horizontal), tile 512; objetivo 1800 -> nivel con 1800 de ancho.
    const dzi = `<Image TileSize="512" Overlap="0" Format="jpg"><Size Width="3600" Height="400"/></Image>`;
    const files: Record<string, Buffer> = { "d/s.dzi": Buffer.from(dzi) };
    for (let c = 0; c < 4; c++) files[`d/s_files/11/${c}_0.jpg`] = await gray(c < 3 ? 512 : 264, 200, 190);
    const src: ImageSource = async (p) => files[p] ?? null;
    const m = mosaic({ format: "dzi", path: "d/s.dzi", rootRowPx: 0, tipRowPx: 3600 });
    const out = await stripImage(src, m);
    const md = await sharp(out!).metadata();
    expect([md.width, md.height]).toEqual([1800, 200]);
  });
});

describe("stripImage", () => {
  it("tira vertical 400x8000 rootAtTop -> horizontal de 1800 de ancho", async () => {
    const src = serve(await gray(400, 8000, 200));
    const m = mosaic({ widthPx: 400, heightPx: 8000, rootAtTop: true, rootRowPx: 0, tipRowPx: 8000 });
    const out = await stripImage(src, m);
    const md = await sharp(out!).metadata();
    expect(md.width).toBe(1800);
    expect(md.height).toBe(90);
  });
  it("la tira sale sin marcadores", async () => {
    const src = serve(await gray(300, 6000, 128));
    const out = await stripImage(src, mosaic({ widthPx: 300, heightPx: 6000, rootAtTop: true }));
    const { data, info } = await sharp(out!).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let red = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      if (data[i]! > 200 && data[i + 1]! < 80 && data[i + 2]! < 80) red++;
    }
    expect(red).toBe(0);
  });
  it("orientación: raíz arriba -> izquierda, raíz abajo -> izquierda", async () => {
    // Tira vertical 300x6000: franja negra en la raíz (primeras 600 filas arriba), resto gris claro.
    const rootTop = await sharp({ create: { width: 300, height: 6000, channels: 3, background: { r: 220, g: 220, b: 220 } } })
      .composite([{ input: { create: { width: 300, height: 600, channels: 3, background: { r: 0, g: 0, b: 0 } } }, left: 0, top: 0 }])
      .jpeg()
      .toBuffer();
    const a = await stripImage(serve(rootTop), mosaic({ widthPx: 300, heightPx: 6000, rootAtTop: true }));
    const ma = await sharp(a!).metadata();
    expect([ma.width, ma.height]).toEqual([1800, 90]);
    expect((await pixel(a!, 40, 45))[0] ?? 255).toBeLessThan(60);
    expect((await pixel(a!, 1760, 45))[0] ?? 0).toBeGreaterThan(180);
    const rootBottom = await sharp(rootTop).rotate(180).toBuffer();
    const b = await stripImage(serve(rootBottom), mosaic({ widthPx: 300, heightPx: 6000, rootAtTop: false }));
    expect((await pixel(b!, 40, 45))[0] ?? 255).toBeLessThan(60);
    expect((await pixel(b!, 1760, 45))[0] ?? 0).toBeGreaterThan(180);
  });
  it("tira vertical grande (40 MP): reduce antes de girar, sin decodificarla entera en memoria", async () => {
    // Girar a resolución completa decodifica toda la tira (~3 bytes/px: ~120 MB aquí, ~700 MB en una tira real de
    // 80 m) y la copia; reducida primero, el JPEG se decodifica a escala. Se mide el pico de RSS del proceso.
    const big = await gray(1000, 40000, 200);
    await new Promise((r) => setTimeout(r, 20));
    const base = process.memoryUsage().rss;
    let peak = base;
    const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 2);
    const out = await stripImage(serve(big), mosaic({ widthPx: 1000, heightPx: 40000, rootAtTop: true, rootRowPx: 0, tipRowPx: 40000 }));
    peak = Math.max(peak, process.memoryUsage().rss);
    clearInterval(timer);
    const md = await sharp(out!).metadata();
    expect([md.width, md.height]).toEqual([1800, 45]);
    expect((peak - base) / 1048576).toBeLessThan(64);
  });
  it("entrada mala -> null", async () => {
    expect(await stripImage(serve(null), mosaic({}))).toBeNull();
    expect(await stripImage(serve(Buffer.from("zz")), mosaic({}))).toBeNull();
  });
});

describe("dziSource", () => {
  it("compone el nivel más pequeño con lado mayor >= targetPx", async () => {
    const dzi = `<?xml version="1.0"?><Image TileSize="256" Overlap="0" Format="jpg" xmlns="http://schemas.microsoft.com/deepzoom/2008"><Size Width="600" Height="400"/></Image>`;
    const served: string[] = [];
    const tile = (w: number, h: number, c: number) => gray(w, h, c);
    const files: Record<string, Buffer> = {
      "x/m.dzi": Buffer.from(dzi),
      // maxLevel=10; nivel 9 = 300x200 -> teselas 256x200 y 44x200
      "x/m_files/9/0_0.jpg": await tile(256, 200, 50),
      "x/m_files/9/1_0.jpg": await tile(44, 200, 250),
    };
    const src: ImageSource = async (p) => { served.push(p); return files[p] ?? null; };
    const out = await dziSource(src, "x/m.dzi", 300);
    const m = await sharp(out!).metadata();
    expect([m.width, m.height]).toEqual([300, 200]);
    expect((await pixel(out!, 10, 10))[0] ?? 0).toBeLessThan(100);
    expect((await pixel(out!, 290, 10))[0] ?? 0).toBeGreaterThan(200);
    expect(served.some((p) => p.includes("/10/"))).toBe(false);
  });
  it("sin dzi o tesela faltante -> null", async () => {
    expect(await dziSource(serve(null), "x/m.dzi", 300)).toBeNull();
    expect(await dziSource(serve(Buffer.from("no xml")), "x/m.dzi", 300)).toBeNull();
  });
});

describe("limit", () => {
  it("un callback que lanza de forma síncrona rechaza y libera el hueco", async () => {
    const run = limit(1);
    const bad = run((() => { throw new Error("boom"); }) as () => Promise<number>);
    const next = run(async () => 7);
    await expect(bad).rejects.toThrow("boom");
    await expect(next).resolves.toBe(7);
  });
  it("respeta la concurrencia", async () => {
    const run = limit(2);
    let active = 0, peak = 0;
    const task = async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 10)); active--; return 1; };
    await Promise.all(Array.from({ length: 6 }, () => run(task)));
    expect(peak).toBe(2);
  });
});
