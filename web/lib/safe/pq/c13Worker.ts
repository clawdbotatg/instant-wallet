/// <reference lib="webworker" />
import { c13Keys, c13Sign, loadC13 } from "./c13wasm";
import type { C13Req, C13Res } from "./client";

// SPHINCS- C13 off the main thread: the key takes ~0.2 s, a signature ~3 s on a laptop, more on a phone. See client.ts.
self.onmessage = async (e: MessageEvent<C13Req>) => {
  const post = (r: C13Res) => (self as unknown as Worker).postMessage(r);
  const { prf, hash } = e.data;
  try {
    const file = await fetch(new URL("./wasm/sphincs_c13_signer_bg.wasm", import.meta.url));
    if (!file.ok) throw new Error("The post-quantum signer didn't load. Check your connection.");
    loadC13(new Uint8Array(await file.arrayBuffer()));
    const k = c13Keys(prf);
    const sig = hash ? c13Sign(k.words, hash) : undefined;
    post({ ok: true, pq: k.pq, sig });
  } catch (err) {
    post({ ok: false, error: err instanceof Error ? err.message : String(err) });
  } finally {
    prf.fill(0);
  }
};
