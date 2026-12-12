import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { errorResponse, httpStatusFor, importSigningKey, signLease, verifyLease } from "./lease";

const b64url = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => {
  const p = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(p + "=".repeat((4 - (p.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

async function pair() {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  return { kp, pub };
}

const sample = { v: 1, label: "Parque Eólico Peña Nublada — año 2", permits: 5, held: [{ asset_id: "a", state: "reserved" }] };

describe("lease signing", () => {
  it("round-trips including accents and ñ", async () => {
    const { kp, pub } = await pair();
    const signed = await signLease(sample, kp.privateKey, "v1");
    expect(signed.kid).toBe("v1");
    expect(await verifyLease(signed, pub)).toEqual(sample);
  });

  it("uses unpadded base64url", async () => {
    const { kp } = await pair();
    const signed = await signLease(sample, kp.privateKey, "v1");
    expect(signed.payload).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(signed.sig).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("rejects tampered payload, tampered sig and other keys", async () => {
    const { kp, pub } = await pair();
    const other = await pair();
    const s = await signLease(sample, kp.privateKey, "v1");
    const flip = (t: string) => t.slice(0, 5) + (t[5] === "A" ? "B" : "A") + t.slice(6);
    expect(await verifyLease({ ...s, payload: flip(s.payload) }, pub)).toBeNull();
    expect(await verifyLease({ ...s, sig: flip(s.sig) }, pub)).toBeNull();
    expect(await verifyLease(s, other.pub)).toBeNull();
  });

  it("returns null (no throw) for non-base64url input", async () => {
    const { kp, pub } = await pair();
    const s = await signLease(sample, kp.privateKey, "v1");
    expect(await verifyLease({ ...s, sig: "***not base64***" }, pub)).toBeNull();
    expect(await verifyLease({ ...s, payload: "!!" }, pub)).toBeNull();
  });

  it("imports a PKCS8 base64 signing key", async () => {
    const { kp } = await pair();
    const pk8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
    const key = await importSigningKey(btoa(String.fromCharCode(...pk8)));
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    expect(await verifyLease(await signLease(sample, key, "v1"), pub)).toEqual(sample);
  });

  it("verifies the fixed test vector", async () => {
    const v = JSON.parse(readFileSync(new URL("./test-vector.json", import.meta.url), "utf8"));
    expect(await verifyLease(v.lease, fromB64url(v.public_key))).toEqual(v.payload);
    expect(JSON.stringify(v)).not.toMatch(/private|pkcs8/i);
    expect(b64url(fromB64url(v.public_key))).toBe(v.public_key);
  });
});

describe("httpStatusFor", () => {
  it.each([
    ["report_invalid", 400],
    ["input_invalid", 400],
    ["forbidden_project", 403],
    ["license_missing", 404],
    ["license_inactive", 409],
    ["controller_limit", 409],
    ["controller_revoked", 409],
    ["lease_not_found", 409],
    ["x", 500],
  ])("%s -> %i", (code, status) => {
    expect(httpStatusFor(code)).toBe(status);
  });
});

describe("errorResponse", () => {
  it.each([
    "report_invalid", "input_invalid", "forbidden_project", "license_missing",
    "license_inactive", "controller_limit", "controller_revoked", "lease_not_found",
  ])("known code %s keeps its status and code", (c) => {
    expect(errorResponse({ message: c })).toEqual({ status: httpStatusFor(c), body: { error: c } });
  });
  it("22P02 -> 400 input_invalid", () => {
    expect(errorResponse({ code: "22P02", message: 'invalid input syntax for type uuid: "x"' }))
      .toEqual({ status: 400, body: { error: "input_invalid" } });
  });
  it("42501 -> 403 not_allowed", () => {
    expect(errorResponse({ code: "42501", message: "permission denied for function license_sync" }))
      .toEqual({ status: 403, body: { error: "not_allowed" } });
  });
  it("PGRST301/PGRST303 -> 401 unauthorized", () => {
    expect(errorResponse({ code: "PGRST301", message: "JWT expired" })).toEqual({ status: 401, body: { error: "unauthorized" } });
    expect(errorResponse({ code: "PGRST303", message: "x" })).toEqual({ status: 401, body: { error: "unauthorized" } });
  });
  it("unknown error -> 500 internal_error without raw text", () => {
    const r = errorResponse({ code: "XX000", message: "secret relation detail" });
    expect(r).toEqual({ status: 500, body: { error: "internal_error" } });
    expect(JSON.stringify(r)).not.toContain("secret");
  });
});
