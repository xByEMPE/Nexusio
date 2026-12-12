// Genera un par Ed25519 para firmar lotes de licencia.
//   npx tsx scripts/license-keygen.ts           -> imprime LICENSE_SIGNING_KEY y LICENSE_PUBLIC_KEY
//   npx tsx scripts/license-keygen.ts --vector  -> par desechable; escribe test-vector.json (sin llave privada)
// La llave privada impresa va SOLO a los secretos de Supabase; nunca al repo.
import { writeFileSync } from "node:fs";
import { signLease } from "../supabase/functions/license-lease/lease";

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");

async function main() {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  if (process.argv.includes("--vector")) {
    const payload = {
      v: 1,
      lease_id: "00000000-0000-4000-8000-000000000001",
      license_id: "00000000-0000-4000-8000-000000000002",
      project_id: "00000000-0000-4000-8000-000000000003",
      package: "a_one_stop",
      rc_serial: "RC-Ñandú-01",
      install_id: "00000000-0000-4000-8000-000000000004",
      permits: 5,
      machines_total: 20,
      machines_held: 3,
      machines_confirmed: 1,
      available: 12,
      // held lista todos los usos (machines_held); available = 20 - 3 usos - 5 permisos del lote = 12
      held: [
        { asset_id: "00000000-0000-4000-8000-000000000005", state: "reserved" },
        { asset_id: "00000000-0000-4000-8000-000000000006", state: "completed" },
        { asset_id: "00000000-0000-4000-8000-000000000007", state: "confirmed" },
      ],
      issued_at: "2026-12-12T12:00:00+00:00",
      kid: "test",
    };
    const lease = await signLease(payload, kp.privateKey, "test");
    const out = new URL("../supabase/functions/license-lease/test-vector.json", import.meta.url);
    writeFileSync(out, JSON.stringify({ public_key: b64url(pub), payload, lease }, null, 2) + "\n");
    console.log("test-vector.json escrito");
    return;
  }
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
  console.log(`LICENSE_SIGNING_KEY=${b64(pkcs8)}`);
  console.log(`LICENSE_PUBLIC_KEY=${b64url(pub)}`);
}
main();
