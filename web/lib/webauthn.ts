import type { Hex } from "viem";

/** The bytes of WebAuthn: base64url, hex, a DER signature (lib/safe/core.ts encodeWebAuthn makes the Safe's form). */

/**
 * The passkey's domain for a page's host. local.instantwallet.io (your own copy, docs/LOCAL-MODE.md) signs with the
 * instantwallet.io passkey: a page may use its parent domain as the passkey's domain. Same for local.xdai.io, and
 * for stage.instantwallet.io (docs/STAGE.md), so a change is tried there on your real wallet.
 * The page (lib/passkey.ts) and the server's checks (lib/passkeyAuth.ts, lib/alerts.ts) must agree on this.
 */
export const passkeyDomain = (host: string) => host.split(":")[0].replace(/^(local|stage)\./, "");

export const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

export function bytesToBase64url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const b64 = typeof btoa === "function" ? btoa(binary) : Buffer.from(binary, "binary").toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64urlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64url.length % 4)) % 4);
  const binary = typeof atob === "function" ? atob(b64) : Buffer.from(b64, "base64").toString("binary");
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(bytes: Uint8Array): Hex {
  let s = "0x";
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
  return s as Hex;
}

/** DER ECDSA signature -> (r, s) as 32-byte hex. */
export function parseDerSignature(sig: Uint8Array): { r: Hex; s: Hex } {
  let o = 0;
  if (sig[o++] !== 0x30) throw new Error("bad DER: no sequence");
  o++; // sequence length
  if (sig[o++] !== 0x02) throw new Error("bad DER: no r");
  const rLen = sig[o++];
  let r: Uint8Array = sig.slice(o, o + rLen);
  o += rLen;
  if (sig[o++] !== 0x02) throw new Error("bad DER: no s");
  const sLen = sig[o++];
  let s: Uint8Array = sig.slice(o, o + sLen);
  const norm = (v: Uint8Array): Uint8Array => {
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    if (v.length < 32) {
      const p = new Uint8Array(32);
      p.set(v, 32 - v.length);
      v = p;
    }
    return v;
  };
  r = norm(r);
  s = norm(s);
  return { r: bytesToHex(r), s: bytesToHex(s) };
}

