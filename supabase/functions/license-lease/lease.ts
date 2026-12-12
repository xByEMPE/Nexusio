// Firma Ed25519 de lotes de licencia. Solo WebCrypto, TextEncoder/TextDecoder y atob/btoa:
// corre igual en Deno (Edge Function) y en Node (vitest).
// Se firman los bytes UTF-8 del JSON tal como viajan (base64url), sin canonizar.

export type SignedLease = { kid: string; payload: string; sig: string };

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

function toB64url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s) || s.length % 4 === 1) return null;
  try {
    const p = s.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(p + "=".repeat((4 - (p.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function importSigningKey(pkcs8B64: string): Promise<CryptoKey> {
  const raw = atob(pkcs8B64.trim());
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return crypto.subtle.importKey("pkcs8", bytes, { name: "Ed25519" }, false, ["sign"]);
}

export async function signLease(payload: unknown, key: CryptoKey, kid: string): Promise<SignedLease> {
  const bytes = enc.encode(JSON.stringify(payload));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, bytes));
  return { kid, payload: toB64url(bytes), sig: toB64url(sig) };
}

export async function verifyLease(lease: SignedLease, publicKeyRaw: Uint8Array): Promise<unknown | null> {
  try {
    const bytes = fromB64url(lease.payload);
    const sig = fromB64url(lease.sig);
    if (!bytes || !sig) return null;
    const key = await crypto.subtle.importKey("raw", new Uint8Array(publicKeyRaw), { name: "Ed25519" }, false, ["verify"]);
    if (!(await crypto.subtle.verify({ name: "Ed25519" }, key, sig, bytes))) return null;
    return JSON.parse(dec.decode(bytes));
  } catch {
    return null;
  }
}

export function httpStatusFor(code: string): number {
  switch (code) {
    case "report_invalid":
    case "input_invalid":
      return 400;
    case "forbidden_project":
      return 403;
    case "license_missing":
      return 404;
    case "license_inactive":
    case "controller_limit":
    case "controller_revoked":
    case "lease_not_found":
      return 409;
    default:
      return 500;
  }
}

// Traduce un error de la RPC/PostgREST a una respuesta HTTP sin filtrar texto interno.
export function errorResponse(err: { message?: string; code?: string }): { status: number; body: { error: string } } {
  const msg = err.message ?? "";
  const known = httpStatusFor(msg);
  if (known !== 500) return { status: known, body: { error: msg } };
  if (err.code === "22P02") return { status: 400, body: { error: "input_invalid" } };
  if (err.code === "42501") return { status: 403, body: { error: "not_allowed" } };
  if (err.code === "PGRST301" || err.code === "PGRST303") return { status: 401, body: { error: "unauthorized" } };
  return { status: 500, body: { error: "internal_error" } };
}
