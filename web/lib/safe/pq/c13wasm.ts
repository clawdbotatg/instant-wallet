import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { entropyToMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { type Hex, toHex } from "viem";
import type { PQKey } from "./c13";
import { initSync, keygen_from_mnemonic, sign_from_mnemonic } from "./wasm/sphincs_c13_signer.js";

/**
 * EXPERIMENTAL, UNAUDITED: the SPHINCS- C13 signer (docs/PQ.md). It is nconsigny/SPHINCS-'s own Rust signer
 * (signers/signer-wasm @ 61b63f1), built to WebAssembly and not changed: ./wasm holds the build and the glue
 * wasm-bindgen made for it. Its signatures are byte for byte their Python and native signers'.
 *
 * Their signer makes a key from a 24-word phrase, so the passkey's PRF secret becomes one:
 * HKDF-SHA256(secret, INFO) -> 32 bytes -> the BIP-39 words for them -> their key. No one ever sees the words.
 */

/** sha256 of ./wasm/sphincs_c13_signer_bg.wasm (a file's hash, not a key), in two halves. Any other file is
 * refused before it runs. */
export const C13_WASM_SHA256 = "0x" + "bbd21accce08996560bab45b5df7a832" + "400fed724480e3e555385cbad89bc8e1";
/** A C13 signature: R, 7 FORS secrets, 6 FORS paths, 2 layers. */
export const C13_SIG_BYTES = 3688;
const INFO = new TextEncoder().encode("instant-wallet pq sphincs-c13 v1");

let loaded = false;
/** Start the signer from its file's bytes. Once. */
export function loadC13(wasm: Uint8Array) {
  if (loaded) return;
  if (toHex(sha256(wasm)) !== C13_WASM_SHA256) throw new Error("The post-quantum signer's file is not the one this site was built with.");
  initSync({ module: wasm });
  loaded = true;
}

const half = (word: string, what: string): Hex => {
  if (!/^0x[0-9a-f]{32}0{32}$/.test(word)) throw new Error(`The post-quantum signer gave an odd ${what}.`);
  return word.slice(0, 34) as Hex;
};
// their signer throws plain strings
const run = <T>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    throw e instanceof Error ? e : new Error(`The post-quantum signer stopped: ${String(e)}`);
  }
};

/** The passkey's PRF secret → the C13 key: its 24 words (the secret: never kept, never shown) and its public key. */
export function c13Keys(prf: Uint8Array): { words: string; pq: PQKey } {
  if (prf.length !== 32) throw new Error("the passkey's secret must be 32 bytes");
  if (!loaded) throw new Error("The post-quantum signer isn't loaded.");
  const entropy = hkdf(sha256, prf, undefined, INFO, 32);
  const words = entropyToMnemonic(entropy, wordlist);
  entropy.fill(0);
  const k = JSON.parse(run(() => keygen_from_mnemonic(words, ""))) as { seed: string; root: string };
  return { words, pq: { seed: half(k.seed, "key"), root: half(k.root, "key") } };
}

/** The C13 signature of a 32-byte hash. Their signer works the hash trees back up to the key's root before it
 * answers, and stops if they don't meet. */
export function c13Sign(words: string, hash: Uint8Array): Hex {
  if (hash.length !== 32) throw new Error("hash must be 32 bytes");
  const sig = run(() => sign_from_mnemonic(words, "", toHex(hash)));
  if (!new RegExp(`^0x[0-9a-f]{${C13_SIG_BYTES * 2}}$`).test(sig)) throw new Error("The post-quantum signature came out wrong. Nothing was sent.");
  return sig as Hex;
}
