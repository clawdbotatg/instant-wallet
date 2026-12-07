import { type Hex, hexToBytes } from "viem";
import type { PQKey } from "./c13";

/**
 * The post-quantum key in the browser (docs/PQ.md). The passkey's PRF secret goes to a worker, which makes the
 * SPHINCS- C13 key from it, signs, and is closed. The secret key is never kept: every signature takes a Face ID.
 */
export type C13Req = { prf: Uint8Array; hash?: Uint8Array };
export type C13Res = { ok: true; pq: PQKey; sig?: Hex } | { ok: false; error: string };

function run(req: C13Req): Promise<Extract<C13Res, { ok: true }>> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./c13Worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<C13Res>) => {
      w.terminate();
      e.data.ok ? resolve(e.data) : reject(new Error(e.data.error));
    };
    w.onerror = e => {
      w.terminate();
      reject(new Error(e.message || "The post-quantum signer stopped."));
    };
    w.postMessage(req, [req.prf.buffer as ArrayBuffer]); // moved, not copied: no second copy of the secret here
  });
}

/** The C13 public key for a passkey's PRF secret. */
export const pqPublic = async (prf: Uint8Array): Promise<PQKey> => (await run({ prf: prf.slice() })).pq;

/** The C13 signature of a 32-byte hash, and the key that made it. */
export async function pqSign(prf: Uint8Array, hash: Hex): Promise<{ pq: PQKey; sig: Hex }> {
  const r = await run({ prf: prf.slice(), hash: hexToBytes(hash) });
  return { pq: r.pq, sig: r.sig! };
}
