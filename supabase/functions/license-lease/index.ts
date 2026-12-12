// Edge Function license-lease: reenvía la llamada del piloto a public.license_sync (con su JWT, así
// aplican RLS y can_fly_project) y firma con Ed25519 el lote que devuelve. Corre en el runtime de Supabase (Deno).
import { createClient } from "npm:@supabase/supabase-js@2";
import { errorResponse, importSigningKey, signLease } from "./lease.ts";

const JSON_HEADERS = { "Content-Type": "application/json" };
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

let keyPromise: Promise<CryptoKey> | null = null;

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return reply(405, { error: "method_not_allowed" });

  const authorization = req.headers.get("Authorization") ?? "";
  if (!/^Bearer\s+\S+/i.test(authorization)) return reply(401, { error: "unauthorized" });

  const signingKey = Deno.env.get("LICENSE_SIGNING_KEY");
  if (!signingKey) return reply(503, { error: "signing_unavailable" });

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
    body = parsed as Record<string, unknown>;
  } catch {
    return reply(400, { error: "input_invalid" });
  }
  const { project_id, rc_serial, install_id, label, report } = body;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (typeof project_id !== "string" || typeof rc_serial !== "string" || typeof install_id !== "string"
    || !UUID.test(project_id) || !UUID.test(install_id)) {
    return reply(400, { error: "input_invalid" });
  }

  // La llave se importa antes de la RPC: sin llave válida no hay efectos secundarios.
  let key: CryptoKey;
  try {
    keyPromise ??= importSigningKey(signingKey);
    key = await keyPromise;
  } catch {
    keyPromise = null;
    return reply(503, { error: "signing_unavailable" });
  }

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authorization } },
  });
  const { data, error } = await supabase.rpc("license_sync", {
    p_project: project_id,
    p_rc_serial: rc_serial,
    p_install_id: install_id,
    p_report: report ?? null,
    p_label: typeof label === "string" ? label : null,
  });

  if (error) {
    const r = errorResponse(error);
    return reply(r.status, r.body);
  }

  const { report: appliedReport, lease, refused } = (data ?? {}) as {
    report: unknown;
    lease: Record<string, unknown> | null;
    refused: string | null;
  };
  // Reporte aplicado pero lote rechazado: no se firma nada; la app da el reporte por aplicado.
  if (refused) return reply(409, { error: refused, report: appliedReport ?? null });
  if (!lease) return reply(500, { error: "lease_missing" });

  try {
    const kid = Deno.env.get("LICENSE_KEY_ID") ?? "v1";
    const signed = await signLease({ ...lease, kid }, key, kid);
    return reply(200, { report: appliedReport ?? null, lease: signed });
  } catch {
    keyPromise = null;
    return reply(503, { error: "signing_unavailable" });
  }
});
