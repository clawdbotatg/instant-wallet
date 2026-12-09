/// <reference lib="webworker" />
import { leanKeys, leanSignHash, leanWipe } from "./leanKeys";
import type { LeanReq, LeanRes } from "./client";

// leanSPHINCS off the main thread: the key takes ~3 s on a laptop, a signature ~0.4 s more. See client.ts.
self.onmessage = (e: MessageEvent<LeanReq>) => {
  const post = (r: LeanRes) => (self as unknown as Worker).postMessage(r);
  const { prf, hash } = e.data;
  try {
    const k = leanKeys(prf);
    try {
      post({ ok: true, pq: k.pq, sig: hash ? leanSignHash(k, hash) : undefined });
    } finally {
      leanWipe(k.sk);
    }
  } catch (err) {
    post({ ok: false, error: err instanceof Error ? err.message : String(err) });
  } finally {
    prf.fill(0);
  }
};
