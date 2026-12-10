/// <reference lib="webworker" />
import { hexToBytes } from "viem";
import { onVer, pqSignerAddress, slhHash } from "./lean";
import { leanKeys, leanSignHash, leanWipe } from "./leanKeys";
import type { LeanReq, LeanRes } from "./client";

// leanSPHINCS off the main thread: the key takes ~3 s on a laptop, a signature ~0.4 s more. See client.ts.
self.onmessage = (e: MessageEvent<LeanReq>) => {
  const post = (r: LeanRes) => (self as unknown as Worker).postMessage(r);
  const { prf, tie } = e.data;
  try {
    const k = leanKeys(prf);
    try {
      // only ever a hash tied to a network and a both-keys signer (client.ts Tie)
      const h = tie && hexToBytes(slhHash(tie.chainId, "signer" in tie ? tie.signer : pqSignerAddress(tie.x, tie.y, onVer(k.pq, tie.v)), tie.hash));
      post({ ok: true, pq: k.pq, sig: h ? leanSignHash(k, h) : undefined });
    } finally {
      leanWipe(k.sk);
    }
  } catch (err) {
    post({ ok: false, error: err instanceof Error ? err.message : String(err) });
  } finally {
    prf.fill(0);
  }
};
