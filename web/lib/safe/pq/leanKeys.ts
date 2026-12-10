import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { type Hex, toHex } from "viem";
import type { PQKey } from "./lean";
import { LEAN_KEY_BYTES, LEAN_SIG_BYTES, type LeanSecret, leanKeygen, leanSign, leanVerify, leanWipe } from "./leansphincs";

/**
 * EXPERIMENTAL, UNAUDITED: the leanSPHINCS key of a passkey (docs/PQ.md). The scheme is in leansphincs.ts.
 *
 * The passkey's PRF secret becomes the scheme's 32-byte seed: HKDF-SHA256(secret, INFO). The seed is never kept and
 * never shown. A new key: nothing an earlier signer of this site made (SLH-DSA, SPHINCS- C13) is used.
 */
const INFO = new TextEncoder().encode("instant-wallet pq leansphincs v1");

/** The passkey's PRF secret → its leanSPHINCS key. About 3 s. Wipe `sk` with leanWipe when done. */
export function leanKeys(prf: Uint8Array): { sk: LeanSecret; pk: Uint8Array; pq: PQKey } {
  if (prf.length !== 32) throw new Error("the passkey's secret must be 32 bytes");
  const seed = hkdf(sha256, prf, undefined, INFO, 32);
  const { pk, sk } = leanKeygen(seed);
  seed.fill(0);
  return { sk, pk, pq: { seed: toHex(pk.subarray(0, LEAN_KEY_BYTES)), root: toHex(pk.subarray(LEAN_KEY_BYTES)) } };
}

/** The signature of a 32-byte hash, as wedgie-pq's LeanKey checks it: the key signs the hash, then four zero
 * bytes. It is verified here, the way the contract does, before it leaves. And it is made twice and compared, as
 * the wedgie does: a fault while a tree is built can give a signature that verifies but makes a one-time key sign a
 * second value, which would let someone forge the post-quantum half. Two runs that agree are not that. */
export function leanSignHash(k: { sk: LeanSecret; pk: Uint8Array }, hash: Uint8Array): Hex {
  if (hash.length !== 32) throw new Error("hash must be 32 bytes");
  const m = new Uint8Array(36);
  m.set(hash);
  const sig = leanSign(k.sk, m);
  const again = leanSign(k.sk, m);
  if (sig.length !== LEAN_SIG_BYTES || again.length !== sig.length || !sig.every((b, i) => b === again[i]) || !leanVerify(k.pk, m, sig))
    throw new Error("The post-quantum signature came out wrong. Nothing was sent.");
  return toHex(sig);
}

export { leanWipe };
