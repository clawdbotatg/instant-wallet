/// <reference lib="webworker" />
import { toHex } from "viem";
import { slhKeys, slhSign } from "./slh";
import type { SlhReq, SlhRes } from "./client";

// SLH-DSA off the main thread: the key takes ~0.2 s, a signature ~1.2 s on a laptop, more on a phone. See client.ts.
self.onmessage = (e: MessageEvent<SlhReq>) => {
  const post = (r: SlhRes) => (self as unknown as Worker).postMessage(r);
  const { prf, hash } = e.data;
  try {
    const k = slhKeys(prf);
    const sig = hash ? toHex(slhSign(k.secretKey, hash)) : undefined;
    k.secretKey.fill(0);
    post({ ok: true, pq: k.pq, sig });
  } catch (err) {
    post({ ok: false, error: err instanceof Error ? err.message : String(err) });
  } finally {
    prf.fill(0);
  }
};
