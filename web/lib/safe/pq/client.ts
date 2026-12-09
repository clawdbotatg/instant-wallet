import { type Hex, hexToBytes } from "viem";
import type { PQKey } from "./lean";

/**
 * The post-quantum key in the browser (docs/PQ.md). The passkey's PRF secret goes to a worker, which makes the
 * leanSPHINCS key from it, signs, and is closed. The secret key is never kept: every signature takes a Face ID.
 */
export type LeanReq = { prf: Uint8Array; hash?: Uint8Array };
export type LeanRes = { ok: true; pq: PQKey; sig?: Hex } | { ok: false; error: string };

function run(req: LeanReq): Promise<Extract<LeanRes, { ok: true }>> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./leanWorker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<LeanRes>) => {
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

/** The leanSPHINCS public key for a passkey's PRF secret. */
export const pqPublic = async (prf: Uint8Array): Promise<PQKey> => (await run({ prf: prf.slice() })).pq;

/** The leanSPHINCS signature of a 32-byte hash, and the key that made it. */
export async function pqSign(prf: Uint8Array, hash: Hex): Promise<{ pq: PQKey; sig: Hex }> {
  const r = await run({ prf: prf.slice(), hash: hexToBytes(hash) });
  return { pq: r.pq, sig: r.sig! };
}
