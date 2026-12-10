import type { Address, Hex } from "viem";
import type { PQKey } from "./lean";

/**
 * The post-quantum key in the browser (docs/PQ.md). The passkey's PRF secret goes to a worker, which makes the
 * leanSPHINCS key from it, signs, and is closed. The secret key is never kept: every signature takes a Face ID.
 */
/** `tie`: sign `tie.hash` as BothSigner asks, tied to the network and to a both-keys signer (lean.ts slhHash). The
 * signer is `signer`, or for a key whose signer isn't known before the key is made (the upgrade) the one of passkey
 * (x, y) and this key on build `v` of the verifier. The key that comes back has no `v`: the caller knows which
 * build it asked for.
 * The worker signs nothing else: never 32 bytes handed to it as they are. The verifier can't tell a tied hash from
 * a plain one, so a key that signed whatever it was given could be made to sign the both-keys half of any
 * transaction (the wedgie-pq audit, 12-10). */
export type Tie = { chainId: number; hash: Hex } & ({ signer: Address } | { x: Hex; y: Hex; v: number });
export type LeanReq = { prf: Uint8Array; tie?: Tie };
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

/** The leanSPHINCS signature of `tie.hash` as a both-keys signer asks for it, and the key that made it. With
 * (x, y, v) in place of the signer: a new key and its first signature in one go. */
export async function pqSignTied(prf: Uint8Array, tie: Tie): Promise<{ pq: PQKey; sig: Hex }> {
  const r = await run({ prf: prf.slice(), tie });
  return { pq: r.pq, sig: r.sig! };
}
