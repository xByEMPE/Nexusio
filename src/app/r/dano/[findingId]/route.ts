import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { safeNext } from "@/lib/auth/safe-next";
import { getViewer } from "@/lib/auth/viewer";
import { publicOrigin } from "@/lib/http/public-origin";
import { inspectionsEnabled } from "@/lib/inspections/flag";
import { danoLoginPath, danoTarget } from "@/lib/reports/http";
import { createSessionClient } from "@/services/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const notFound = () => new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });

/**
 * «Ver imagen completa» de los reportes: ruta neutra (un mismo archivo sirve a todos) que pide sesión y
 * redirige al visor según el rol. El daño se lee con la SESIÓN: si RLS no lo deja ver, 404 (no se
 * distingue inexistente de sin permiso).
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ findingId: string }> }): Promise<Response> {
  if (!inspectionsEnabled()) return notFound();
  const { findingId } = await ctx.params;
  if (!z.uuid().safeParse(findingId).success) return notFound();

  // Detrás del proxy, nextUrl.origin es la dirección interna: la redirección usa el origen público.
  const origin = publicOrigin(req);
  const redirectTo = (path: string) => {
    const res = NextResponse.redirect(new URL(safeNext(path, "/portal/login"), origin), 303);
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  };

  const viewer = await getViewer();
  if (!viewer) return redirectTo(danoLoginPath(findingId));

  const sb = await createSessionClient();
  if (!sb) return notFound();
  const { data: finding } = await sb
    .from("findings")
    .select("id, project_id, inspection_id, capture_id")
    .eq("id", findingId)
    .maybeSingle();
  if (!finding) return notFound();

  return redirectTo(danoTarget(finding, viewer.platformRole));
}
