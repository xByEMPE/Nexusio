import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import { removeReportFiles } from "./cleanup";

type Obj = { name: string; id: string | null };

/**
 * Cliente de servicio falso: `inspections` da el proyecto; el bucket guarda rutas completas y `list(prefijo)` devuelve,
 * como Storage, los nombres relativos al prefijo (carpetas con id null), ordenados y paginados con limit/offset.
 */
function fakeService(
  opts: {
    project?: string | null;
    lookupError?: unknown;
    objects?: string[];
    listError?: unknown;
    removeError?: unknown;
    removeThrows?: boolean;
  } = {},
) {
  const objects = new Set(opts.objects ?? []);
  const removed: { bucket: string; paths: string[] }[] = [];
  const lists: { bucket: string; prefix: string; limit: number; offset: number }[] = [];
  const eq = vi.fn(() => ({
    maybeSingle: async () => ({
      data: opts.project === null ? null : { project_id: opts.project ?? "p1" },
      error: opts.lookupError ?? null,
    }),
  }));
  const db = {
    from: vi.fn(() => ({ select: () => ({ eq }) })),
    storage: {
      from: (bucket: string) => ({
        list: async (prefix: string, o: { limit: number; offset: number }) => {
          lists.push({ bucket, prefix, limit: o.limit, offset: o.offset });
          if (opts.listError) return { data: null, error: opts.listError };
          const base = prefix.replace(/\/+$/, "") + "/";
          const entries = new Map<string, Obj>();
          for (const full of objects) {
            if (!full.startsWith(base)) continue;
            const rest = full.slice(base.length);
            const [head, ...tail] = rest.split("/");
            entries.set(head!, { name: head!, id: tail.length ? null : `id-${rest}` });
          }
          const page = [...entries.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(o.offset, o.offset + o.limit);
          return { data: page, error: null };
        },
        remove: async (paths: string[]) => {
          if (opts.removeThrows) throw new Error("red caída");
          removed.push({ bucket, paths });
          if (!opts.removeError) for (const p of paths) objects.delete(p);
          return { data: [], error: opts.removeError ?? null };
        },
      }),
    },
  };
  return { db: db as unknown as SupabaseClient<Database>, removed, lists, objects, eq };
}

const OBJECTS = [
  "p1/i1/reporte-es-0123456789abcdef-1a2b3c4d.pdf",
  // Huérfano: una subida que venció su plazo y llegó después con otra huella.
  "p1/i1/reporte-es-fedcba9876543210-1a2b3c4d.pdf",
  "p1/i1/reporte-en-00112233aabbccdd-1a2b3c4d.xlsx",
  // Otra inspección del mismo proyecto: no se toca.
  "p1/i2/reporte-es-0123456789abcdef-1a2b3c4d.pdf",
];

describe("removeReportFiles", () => {
  it("borra todo lo que hay bajo {proyecto}/{inspección}/ en inspection-reports, huérfanos incluidos", async () => {
    const s = fakeService({ objects: OBJECTS });
    await removeReportFiles(s.db, "i1");
    expect(s.eq).toHaveBeenCalledWith("id", "i1");
    expect(s.lists[0]).toMatchObject({ bucket: "inspection-reports", prefix: "p1/i1", offset: 0, limit: 100 });
    expect(s.removed).toEqual([{ bucket: "inspection-reports", paths: OBJECTS.slice(0, 3).sort() }]);
    expect([...s.objects]).toEqual(["p1/i2/reporte-es-0123456789abcdef-1a2b3c4d.pdf"]);
  });

  it("más de 100 objetos: lista por páginas de 100 y los borra todos", async () => {
    const many = Array.from({ length: 230 }, (_, i) => `p1/i1/reporte-es-${String(i).padStart(16, "0")}-1a2b3c4d.pdf`);
    const s = fakeService({ objects: many });
    await removeReportFiles(s.db, "i1");
    expect(s.lists.map((l) => l.offset)).toEqual([0, 100, 200]);
    expect(s.removed.flatMap((r) => r.paths).sort()).toEqual(many);
    expect(s.removed.every((r) => r.paths.length <= 100)).toBe(true);
    expect(s.objects.size).toBe(0);
  });

  it("no borra carpetas; sin archivos no llama a remove; volver a llamarla no hace nada (idempotente)", async () => {
    const s = fakeService({ objects: ["p1/i1/sub/x.pdf"] });
    await removeReportFiles(s.db, "i1");
    expect(s.removed).toEqual([]);
    const t = fakeService({ objects: OBJECTS });
    await removeReportFiles(t.db, "i1");
    await removeReportFiles(t.db, "i1");
    expect(t.removed).toHaveLength(1);
  });

  it("errores de Storage o de la consulta no lanzan (se registran)", async () => {
    await expect(removeReportFiles(fakeService({ objects: OBJECTS, removeError: { message: "boom" } }).db, "i1")).resolves.toBeUndefined();
    await expect(removeReportFiles(fakeService({ objects: OBJECTS, removeThrows: true }).db, "i1")).resolves.toBeUndefined();
    const listFails = fakeService({ objects: OBJECTS, listError: { message: "boom" } });
    await expect(removeReportFiles(listFails.db, "i1")).resolves.toBeUndefined();
    expect(listFails.removed).toEqual([]);
    const lookupFails = fakeService({ objects: OBJECTS, lookupError: { message: "boom" } });
    await expect(removeReportFiles(lookupFails.db, "i1")).resolves.toBeUndefined();
    expect(lookupFails.removed).toEqual([]);
  });

  it("inspección que ya no existe: nada que borrar", async () => {
    const s = fakeService({ project: null, objects: OBJECTS });
    await removeReportFiles(s.db, "i1");
    expect(s.lists).toEqual([]);
    expect(s.removed).toEqual([]);
  });
});
