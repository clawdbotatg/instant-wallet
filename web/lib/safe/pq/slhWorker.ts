/// <reference lib="webworker" />
import { toHex } from "viem";
import { slhKeys, slhSign } from "./slh";
import type { SlhReq, SlhRes } from "./client";

// SLH-DSA off the main thread: the key takes ~0.2 s, a signature ~1.2 s on a laptop, more on a phone. See client.ts.
self.onmessage = (e: MessageEvent<SlhReq>) => {
  const post = (r: SlhRes) => (self as unknown as Worker).postMessage(r);
  const { prf, hash } = e.data;
  let secret: Uint8Array | undefined;
  try {
    const k = slhKeys(prf);
    secret = k.secretKey;
    const sig = hash ? toHex(slhSign(k.secretKey, hash)) : undefined;
    post({ ok: true, pq: k.pq, sig });
  } catch (err) {
    post({ ok: false, error: err instanceof Error ? err.message : String(err) });
  } finally {
    secret?.fill(0);
    prf.fill(0);
  }
};
