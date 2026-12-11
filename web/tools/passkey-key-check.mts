// The passkey's key read from the attestation object matches the real key (lib/passkey.ts, keyFromAttestation).
// Run: npx tsx tools/passkey-key-check.mts
import { keyFromAttestation } from "../lib/passkey";

const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));
const cat = (...p: (Uint8Array | number[])[]) => new Uint8Array(p.flatMap((x) => [...x]));
const text = (s: string) => cat([0x60 + s.length], new TextEncoder().encode(s));
const bytes = (b: Uint8Array) => cat(b.length < 24 ? [0x40 + b.length] : b.length < 256 ? [0x58, b.length] : [0x59, b.length >> 8, b.length & 255], b);

let bad = 0;
const ok = (name: string, pass: boolean) => { console.log(pass ? "ok  " : "FAIL", name); if (!pass) bad++; };

for (const idLen of [16, 20, 32, 64]) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const x = b64(jwk.x!), y = b64(jwk.y!);
  // COSE key: {1: 2, 3: -7, -1: 1, -2: x, -3: y}
  const cose = cat([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21], bytes(x), [0x22], bytes(y));
  const id = crypto.getRandomValues(new Uint8Array(idLen));
  const authData = cat(new Uint8Array(32), [0x5d], [0, 0, 0, 0], new Uint8Array(16), [idLen >> 8, idLen & 255], id, cose);
  const att = cat([0xa3], text("fmt"), text("none"), text("attStmt"), [0xa0], text("authData"), bytes(authData));
  const same = (k: ReturnType<typeof keyFromAttestation>) => !!k && Buffer.from(k.x).equals(Buffer.from(x)) && Buffer.from(k.y).equals(Buffer.from(y));
  ok(`id ${idLen}: from the attestation object`, same(keyFromAttestation(att)));
  ok(`id ${idLen}: from the authenticator data`, same(keyFromAttestation(new Uint8Array(0), authData)));
  const off = authData.slice(); off[off.length - 1] ^= 1;
  ok(`id ${idLen}: a point off the curve is refused`, keyFromAttestation(att, off) === null);
  const noKey = authData.slice(0, 37); noKey[32] = 0x05;
  ok(`id ${idLen}: no key attached is refused`, keyFromAttestation(att, noKey) === null);
}
ok("junk is refused", keyFromAttestation(new Uint8Array([1, 2, 3])) === null);
process.exit(bad ? 1 : 0);
