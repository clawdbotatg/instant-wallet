import { keccakP } from "@noble/hashes/sha3.js";

/**
 * EXPERIMENTAL, UNAUDITED: leanSPHINCS (github.com/ethereum/lean-sphincs at 164608f), the "standard users" profile:
 * the signer keeps the first 2^10 leaves of the top tree. It follows their Python signer (evm/sphincs.py)
 * definition by definition, and gives its bytes: tools/pq-lean-check.mts checks their four test vectors, and
 * the wedgie's signer for a random key. Their scheme is under audit and may change.
 *
 * No browser APIs, nothing kept between calls but scratch space. One caller at a time (a worker).
 */

const N = 18; // bytes of a hash value
const LAYERS = [5, 5, 18]; // tree heights, bottom layer first
const K = 16; // FORS: K trees of height A
const A = 10;
const V = 36; // WOTS+C: V chains of W positions, digits of sum T
const W = 16;
const T = 340;
const B = 10; // the profile: 2^B kept leaves of the top tree
/** Bytes of a message. */
export const LEAN_MSG_BYTES = 36;
/** Bytes of a signature: R, the FORS openings, then a one-time signature and a path per layer. */
export const LEAN_SIG_BYTES = N + K * (A + 1) * N + LAYERS.reduce((s, h) => s + 4 + V * N + h * N, 0);
/** Bytes of each half of a public key (P and the root). */
export const LEAN_KEY_BYTES = N;

const ascii = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0));
const TAG = ascii("leanSPHINCS");
const CONTEXT = ascii("leanSPHINCS:n18:h5.5.18:k16a10w16v36T340");
const FRAME = new Uint8Array([0, CONTEXT.length, ...CONTEXT]); // FIPS 205's framing of a message under a context

// Address types. 0 to 6 are FIPS 205's.
const CHAIN = 0, WOTS_PK = 1, TREE = 2, FORS_TREE = 3, FORS_ROOTS = 4, WOTS_PRF = 5, FORS_PRF = 6, ENCODING = 7, SURROGATE = 8, KEYS = 9;

// ---- Keccak-256 and SHAKE256 (rate 136 bytes) over one state

const RATE = 136;
const st = new Uint32Array(50);
const s8 = new Uint8Array(st.buffer);
if (new Uint8Array(new Uint32Array([1]).buffer)[0] !== 1) throw new Error("leanSPHINCS: this machine's byte order isn't supported");

function sponge(data: Uint8Array, len: number, suffix: number, out: number): Uint8Array {
  st.fill(0);
  let at = 0;
  for (; len - at >= RATE; at += RATE) {
    for (let i = 0; i < RATE; i++) s8[i] ^= data[at + i];
    keccakP(st, 24);
  }
  for (let i = 0; i < len - at; i++) s8[i] ^= data[at + i];
  s8[len - at] ^= suffix;
  s8[RATE - 1] ^= 0x80;
  keccakP(st, 24);
  const o = new Uint8Array(out);
  for (let got = 0; ; ) {
    const n = Math.min(RATE, out - got);
    o.set(s8.subarray(0, n), got);
    got += n;
    if (got >= out) return o;
    keccakP(st, 24);
  }
}
const cat = (...parts: Uint8Array[]) => {
  const o = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) (o.set(p, at), (at += p.length));
  return o;
};
const keccak256 = (data: Uint8Array) => sponge(data, data.length, 0x01, 32);

// ---- The tweakable hash. `inb` is P (18 bytes) ‖ the address (22) ‖ what is hashed, built in place.

const inb = new Uint8Array(40 + V * N);
const X = 40; // where what is hashed starts

/** The 22-byte compressed address of FIPS 205 (ADRSc): layer, tree (8 bytes), type, key pair, two words. */
function adrs(layer: number, tree: number, typ: number, keypair = 0, word2 = 0, word3 = 0) {
  inb[18] = layer;
  inb[19] = inb[20] = inb[21] = inb[22] = 0;
  inb[23] = tree >>> 24; inb[24] = tree >>> 16; inb[25] = tree >>> 8; inb[26] = tree;
  inb[27] = typ;
  inb[28] = keypair >>> 24; inb[29] = keypair >>> 16; inb[30] = keypair >>> 8; inb[31] = keypair;
  inb[32] = word2 >>> 24; inb[33] = word2 >>> 16; inb[34] = word2 >>> 8; inb[35] = word2;
  inb[36] = word3 >>> 24; inb[37] = word3 >>> 16; inb[38] = word3 >>> 8; inb[39] = word3;
}
/** Keccak-256 of the first `len` bytes of inb (less than one block). The hash value is s8[0..N). */
function th1(len: number) {
  st.fill(0);
  s8.set(inb.subarray(0, len));
  s8[len] ^= 0x01;
  s8[RATE - 1] ^= 0x80;
  keccakP(st, 24);
}
/** th over `xLen` bytes already at inb[X..], any length. */
const th = (xLen: number): Uint8Array => sponge(inb, X + xLen, 0x01, N);
/** `count` secrets from one SHAKE256 call over P ‖ the address ‖ S. */
function secrets(S: Uint8Array, count: number): Uint8Array {
  inb.set(S, X);
  const o = sponge(inb, X + S.length, 0x1f, count * N);
  inb.fill(0, X, X + S.length);
  return o;
}

type Node = (z: number, i: number) => void; // sets the address of node i at height z

/** The levels of a tree, leaves first. Each level is its nodes, N bytes each. */
function merkle(leaves: Uint8Array, node: Node): Uint8Array[] {
  const levels = [leaves];
  for (let z = 1; levels[z - 1].length > N; z++) {
    const low = levels[z - 1];
    const up = new Uint8Array(low.length / 2);
    for (let i = 0; i < up.length / N; i++) {
      node(z, i);
      inb.set(low.subarray(2 * i * N, 2 * i * N + 2 * N), X);
      th1(X + 2 * N);
      up.set(s8.subarray(0, N), i * N);
    }
    levels.push(up);
  }
  return levels;
}
/** The siblings of `leaf` in the first `height` levels. */
function pathOf(levels: Uint8Array[], leaf: number, height: number): Uint8Array {
  const o = new Uint8Array(height * N);
  for (let z = 0; z < height; z++) o.set(levels[z].subarray(((leaf >> z) ^ 1) * N, ((leaf >> z) ^ 1) * N + N), z * N);
  return o;
}
/** The root from a leaf and its siblings. */
function climb(value: Uint8Array, index: number, path: Uint8Array, node: Node): Uint8Array {
  let v = value;
  for (let z = 1; z <= path.length / N; z++) {
    const sib = path.subarray((z - 1) * N, z * N);
    node(z, index >> z);
    const left = ((index >> (z - 1)) & 1) === 0;
    inb.set(left ? v : sib, X);
    inb.set(left ? sib : v, X + N);
    th1(X + 2 * N);
    v = s8.slice(0, N);
  }
  return v;
}

// ---- WOTS+C: a one-time key of V chains, at (layer, tree, leaf)

/** Chain i from position `start` to `end`. The value is at inb[X..X+N) before and after. */
function chain(layer: number, tree: number, leaf: number, i: number, start: number, end: number) {
  adrs(layer, tree, CHAIN, leaf, i, 0);
  for (let j = start; j < end; j++) {
    inb[39] = j;
    th1(X + N);
    inb.set(s8.subarray(0, N), X);
  }
}
/** The V digits of what a one-time key signs, 4 bits each, and their sum. M and the counter are in inb. */
const dig = new Uint8Array(V);
function digits(): number {
  th1(X + N + 4);
  let sum = 0;
  for (let i = 0; i < V; i++) sum += dig[i] = i & 1 ? s8[i >> 1] & 15 : s8[i >> 1] >> 4;
  return sum;
}
function wotsSecrets(S: Uint8Array, layer: number, tree: number, leaf: number): Uint8Array {
  adrs(layer, tree, WOTS_PRF, leaf);
  return secrets(S, V);
}
function wotsPk(S: Uint8Array, layer: number, tree: number, leaf: number): Uint8Array {
  const sk = wotsSecrets(S, layer, tree, leaf);
  const ends = new Uint8Array(V * N);
  for (let i = 0; i < V; i++) {
    inb.set(sk.subarray(i * N, i * N + N), X);
    chain(layer, tree, leaf, i, 0, W - 1);
    ends.set(inb.subarray(X, X + N), i * N);
  }
  sk.fill(0);
  adrs(layer, tree, WOTS_PK, leaf);
  inb.set(ends, X);
  return th(V * N);
}
function wotsSign(S: Uint8Array, layer: number, tree: number, leaf: number, M: Uint8Array): Uint8Array {
  const sig = new Uint8Array(4 + V * N);
  adrs(layer, tree, ENCODING, leaf);
  inb.set(M, X);
  let c = 0;
  for (; ; c++) {
    // the least counter whose digits sum to T
    inb[X + N] = c >>> 24; inb[X + N + 1] = c >>> 16; inb[X + N + 2] = c >>> 8; inb[X + N + 3] = c;
    if (digits() === T) break;
    if (c === 0xffffffff) throw new Error("leanSPHINCS: no counter found");
  }
  const x = dig.slice();
  sig.set(inb.subarray(X + N, X + N + 4));
  const sk = wotsSecrets(S, layer, tree, leaf);
  for (let i = 0; i < V; i++) {
    inb.set(sk.subarray(i * N, i * N + N), X);
    chain(layer, tree, leaf, i, 0, x[i]);
    sig.set(inb.subarray(X, X + N), 4 + i * N);
  }
  sk.fill(0);
  return sig;
}
function wotsPkFromSig(layer: number, tree: number, leaf: number, M: Uint8Array, sig: Uint8Array): Uint8Array | null {
  adrs(layer, tree, ENCODING, leaf);
  inb.set(M, X);
  inb.set(sig.subarray(0, 4), X + N);
  if (digits() !== T) return null;
  const x = dig.slice();
  const ends = new Uint8Array(V * N);
  for (let i = 0; i < V; i++) {
    inb.set(sig.subarray(4 + i * N, 4 + i * N + N), X);
    chain(layer, tree, leaf, i, x[i], W - 1);
    ends.set(inb.subarray(X, X + N), i * N);
  }
  adrs(layer, tree, WOTS_PK, leaf);
  inb.set(ends, X);
  return th(V * N);
}
const treeNode = (layer: number, tree: number): Node => (z, i) => adrs(layer, tree, TREE, 0, z, i);

// ---- FORS: K trees of 2^A secrets under the leaf (tree, leaf) of the bottom layer

const forsNode = (tree: number, leaf: number, c: number): Node => (z, i) => adrs(0, tree, FORS_TREE, leaf, z, (c << (A - z)) + i);

function forsSign(S: Uint8Array, tree: number, leaf: number, indices: number[]): { M: Uint8Array; sig: Uint8Array } {
  const roots = new Uint8Array(K * N);
  const sig = new Uint8Array(K * (A + 1) * N);
  for (let c = 0; c < K; c++) {
    const s = indices[c];
    const node = forsNode(tree, leaf, c);
    adrs(0, tree, FORS_PRF, leaf, 0, c << A); // the address of the tree's first leaf
    const sk = secrets(S, 1 << A);
    const leaves = new Uint8Array(sk.length);
    for (let j = 0; j < 1 << A; j++) {
      node(0, j);
      inb.set(sk.subarray(j * N, j * N + N), X);
      th1(X + N);
      leaves.set(s8.subarray(0, N), j * N);
    }
    const levels = merkle(leaves, node);
    roots.set(levels[A], c * N);
    sig.set(sk.subarray(s * N, s * N + N), c * (A + 1) * N);
    sig.set(pathOf(levels, s, A), c * (A + 1) * N + N);
    sk.fill(0);
  }
  adrs(0, tree, FORS_ROOTS, leaf);
  inb.set(roots, X);
  return { M: th(K * N), sig };
}
function forsPkFromSig(tree: number, leaf: number, indices: number[], sig: Uint8Array): Uint8Array {
  const roots = new Uint8Array(K * N);
  for (let c = 0; c < K; c++) {
    const s = indices[c];
    const opening = sig.subarray(c * (A + 1) * N, (c + 1) * (A + 1) * N);
    const node = forsNode(tree, leaf, c);
    node(0, s);
    inb.set(opening.subarray(0, N), X);
    th1(X + N);
    roots.set(climb(s8.slice(0, N), s, opening.subarray(N), node), c * N);
  }
  adrs(0, tree, FORS_ROOTS, leaf);
  inb.set(roots, X);
  return th(K * N);
}

// ---- The digest of a message: FIPS 205's H_msg. It picks the leaf of the hypertree and the K FORS secrets.

function digest(R: Uint8Array, P: Uint8Array, root: Uint8Array, m: Uint8Array): { index: number; indices: number[] } {
  const d = keccak256(cat(R, P, root, FRAME, m));
  const indices: number[] = [];
  for (let c = 0; c < K; c++) {
    const bit = A * c, b = bit >> 3; // the K FORS indices, A bits each (160 bits)
    indices.push((((d[b] << 16) | (d[b + 1] << 8) | d[b + 2]) >> (24 - A - (bit & 7))) & ((1 << A) - 1));
  }
  // 28 bits: the leaf, bottom layer lowest
  const index = ((((d[20] << 16) | (d[21] << 8) | d[22]) & 0x7fffff) * 32 + (d[23] & 31)) >>> 0;
  return { index, indices };
}
/** (tree, leaf) of the index at a layer. */
function position(index: number, layer: number): [number, number] {
  let e = index;
  for (let l = 0; l < layer; l++) e = Math.floor(e / 2 ** LAYERS[l]);
  return [Math.floor(e / 2 ** LAYERS[layer]), e % 2 ** LAYERS[layer]];
}

// ---- Key generation, signing, verification

export type LeanSecret = { S: Uint8Array; P: Uint8Array; prf: Uint8Array; root: Uint8Array; kept: Uint8Array[]; surrogates: Uint8Array };

/** The key of the 32-byte seed S. About 565,000 Keccak permutations. `pk` is P ‖ root. */
export function leanKeygen(S: Uint8Array): { pk: Uint8Array; sk: LeanSecret } {
  if (S.length !== 32) throw new Error("leanSPHINCS: the seed must be 32 bytes");
  // the profile in P's place: a key per profile
  inb.fill(0);
  inb.set(TAG);
  inb[17] = B;
  adrs(0, 0, KEYS);
  inb.set(S, X);
  const o = sponge(inb, X + 32, 0x1f, N + 32);
  inb.fill(0, X, X + 32);
  const P = o.slice(0, N), prf = o.slice(N);
  o.fill(0);
  inb.set(P);
  const leaves = new Uint8Array((1 << B) * N);
  for (let j = 0; j < 1 << B; j++) leaves.set(wotsPk(S, 2, 0, j), j * N);
  const node = treeNode(2, 0);
  const kept = merkle(leaves, node);
  // the surrogates of the top tree, from height B up, are the blocks of one SHAKE256 call
  adrs(2, 0, SURROGATE);
  const surrogates = secrets(S, LAYERS[2] - B);
  let root = kept[B].slice();
  for (let z = B + 1; z <= LAYERS[2]; z++) {
    node(z, 0);
    inb.set(root, X);
    inb.set(surrogates.subarray((z - B - 1) * N, (z - B) * N), X + N);
    th1(X + 2 * N);
    root = s8.slice(0, N);
  }
  return { pk: cat(P, root), sk: { S: S.slice(), P, prf, root, kept, surrogates } };
}

/** The signature of a 36-byte message: 5,646 bytes. */
export function leanSign(sk: LeanSecret, m: Uint8Array): Uint8Array {
  const { S, P, prf, root, kept, surrogates } = sk;
  if (m.length !== LEAN_MSG_BYTES) throw new Error("leanSPHINCS: a message is 36 bytes");
  inb.set(P);
  // the randomizer: the first of R0, R0 + 1, R0 + 2, ... whose index lands in the kept leaves
  const R = keccak256(cat(prf, P, FRAME, m)).slice(0, N);
  let d = digest(R, P, root, m);
  for (let tries = 0; position(d.index, 2)[1] >= 1 << B; tries++) {
    if (tries === 0xffffffff) throw new Error("leanSPHINCS: no randomizer found");
    for (let i = N - 1; i >= 0; i--) if ((R[i] = (R[i] + 1) & 255) !== 0) break; // R + 1, big-endian, over 18 bytes
    d = digest(R, P, root, m);
  }
  const [tree0, leaf0] = position(d.index, 0);
  const fors = forsSign(S, tree0, leaf0, d.indices);
  const parts = [R, fors.sig];
  let M = fors.M;
  for (let layer = 0; layer < 3; layer++) {
    const [tree, leaf] = position(d.index, layer);
    parts.push(wotsSign(S, layer, tree, leaf, M));
    if (layer < 2) {
      // a lower tree is rebuilt
      const leaves = new Uint8Array((1 << LAYERS[layer]) * N);
      for (let j = 0; j < 1 << LAYERS[layer]; j++) leaves.set(wotsPk(S, layer, tree, j), j * N);
      const levels = merkle(leaves, treeNode(layer, tree));
      parts.push(pathOf(levels, leaf, LAYERS[layer]));
      M = levels[LAYERS[layer]];
    } else {
      parts.push(pathOf(kept, leaf, B), surrogates);
    }
  }
  return cat(...parts);
}

/** True if sig is the signature of m under pk (P ‖ root). What the contract checks. */
export function leanVerify(pk: Uint8Array, m: Uint8Array, sig: Uint8Array): boolean {
  if (pk.length !== 2 * N || m.length !== LEAN_MSG_BYTES || sig.length !== LEAN_SIG_BYTES) return false;
  const P = pk.subarray(0, N), root = pk.subarray(N);
  inb.set(P);
  let at = N + K * (A + 1) * N;
  const d = digest(sig.subarray(0, N), P, root, m);
  const [tree0, leaf0] = position(d.index, 0);
  let M: Uint8Array | null = forsPkFromSig(tree0, leaf0, d.indices, sig.subarray(N, at));
  for (let layer = 0; layer < 3; layer++) {
    const [tree, leaf] = position(d.index, layer);
    M = wotsPkFromSig(layer, tree, leaf, M, sig.subarray(at, at + 4 + V * N));
    if (!M) return false;
    at += 4 + V * N;
    M = climb(M, leaf, sig.subarray(at, at + LAYERS[layer] * N), treeNode(layer, tree));
    at += LAYERS[layer] * N;
  }
  return M.length === N && M.every((b, i) => b === root[i]);
}

/** Wipes a secret key's bytes. */
export function leanWipe(sk: LeanSecret) {
  sk.S.fill(0);
  sk.prf.fill(0);
  inb.fill(0);
  st.fill(0);
}
