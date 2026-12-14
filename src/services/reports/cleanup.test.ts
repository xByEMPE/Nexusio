import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/services/supabase/database.types";
import { removeReportFiles } from "./cleanup";

function fakeService(opts: { project?: string | null; lookupError?: unknown; removeError?: unknown; removeThrows?: boolean } = {}) {
  const removed: { bucket: string; paths: string[] }[] = [];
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
        remove: async (paths: string[]) => {
          if (opts.removeThrows) throw new Error("red caída");
          removed.push({ bucket, paths });
          return { data: [], error: opts.removeError ?? null };
        },
      }),
    },
  };
  return { db: db as unknown as SupabaseClient<Database>, removed, eq };
}

const PATHS = ["p1/i1/reporte-en.pdf", "p1/i1/reporte-en.xlsx", "p1/i1/reporte-es.pdf", "p1/i1/reporte-es.xlsx"];

describe("removeReportFiles", () => {
  it("borra las 4 rutas fijas (es/en × pdf/xlsx) del bucket inspection-reports", async () => {
    const s = fakeService();
    await removeReportFiles(s.db, "i1");
    expect(s.eq).toHaveBeenCalledWith("id", "i1");
    expect(s.removed).toEqual([{ bucket: "inspection-reports", paths: PATHS }]);
  });

  it("idempotente: volver a llamarla pide lo mismo (Storage ignora lo que ya no existe)", async () => {
    const s = fakeService();
    await removeReportFiles(s.db, "i1");
    await removeReportFiles(s.db, "i1");
    expect(s.removed.map((r) => r.paths)).toEqual([PATHS, PATHS]);
  });

  it("errores de Storage o de la consulta no lanzan (se registran)", async () => {
    await expect(removeReportFiles(fakeService({ removeError: { message: "boom" } }).db, "i1")).resolves.toBeUndefined();
    await expect(removeReportFiles(fakeService({ removeThrows: true }).db, "i1")).resolves.toBeUndefined();
    const lookupFails = fakeService({ lookupError: { message: "boom" } });
    await expect(removeReportFiles(lookupFails.db, "i1")).resolves.toBeUndefined();
    expect(lookupFails.removed).toEqual([]);
  });

  it("inspección que ya no existe: nada que borrar", async () => {
    const s = fakeService({ project: null });
    await removeReportFiles(s.db, "i1");
    expect(s.removed).toEqual([]);
  });
});
