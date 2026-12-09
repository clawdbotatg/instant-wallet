// leanSPHINCS in the page (lib/safe/pq/leansphincs.ts) against ethereum/lean-sphincs's own answers.
//   node_modules/.bin/tsx tools/pq-lean-check.mts <a checkout of ethereum/lean-sphincs> [the wedgie's lsphost]
// 1. The four accepted vectors of their EVM test (evm/test/LeanSphincs.t.sol, made by their Python signer from the
//    two seeds in evm/gen.py): the same public key and the same signature, byte for byte, and verify says yes.
// 2. A changed message, signature or key: verify says no.
// 3. With lsphost (wedgie-pq: cc -O2 -DLSP_HOST -o lsphost mp/lsp/lsp.c): a random key and message, the same bytes.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { leanKeygen, leanSign, leanVerify } from "../lib/safe/pq/leansphincs.ts";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const un = (h: string) => new Uint8Array(Buffer.from(h, "hex"));
const [theirs, host] = process.argv.slice(2);
if (!theirs) throw new Error("usage: pq-lean-check.mts <lean-sphincs checkout> [lsphost]");
let bad = 0;
const ok = (c: boolean, what: string) => (console.log(c ? "ok  " : "FAIL", what), c || bad++);

const test = readFileSync(join(theirs, "evm", "test", "LeanSphincs.t.sol"), "utf8");
const seeds = [un("09".repeat(32)), un("07".repeat(32))];
const keys = seeds.map(s => {
  const t = Date.now();
  const k = leanKeygen(s);
  console.log(`    a key: ${Date.now() - t} ms`);
  return k;
});
let n = 0;
for (const m of test.matchAll(/check\("python_key(\d)_(\d)", 0x([0-9a-f]{64}), 0x([0-9a-f]{64}), 0x([0-9a-f]{64}), 0x([0-9a-f]{64}),\s*hex"([0-9a-f]+)"/g)) {
  const [, key, j, P, root, m0, m1, sig] = m;
  const k = keys[+key];
  const msg = un(m0 + m1.slice(0, 8));
  const t = Date.now();
  const mine = leanSign(k.sk, msg);
  const ms = Date.now() - t;
  ok(hex(k.pk) === P.slice(0, 36) + root.slice(0, 36), `key ${key}: their public key`);
  ok(hex(mine) === sig, `key ${key} vector ${j}: their signature, byte for byte (${mine.length} bytes, ${ms} ms)`);
  ok(leanVerify(k.pk, msg, mine), `key ${key} vector ${j}: verify says yes`);
  const flip = (b: Uint8Array, at: number) => ((b = b.slice()), (b[at] ^= 1), b);
  ok(!leanVerify(k.pk, flip(msg, 35), mine) && !leanVerify(flip(k.pk, 0), msg, mine) && !leanVerify(flip(k.pk, 35), msg, mine), `key ${key} vector ${j}: another message or key: no`);
  let no = 0;
  for (let at = 0; at < mine.length; at += 97) no += leanVerify(k.pk, msg, flip(mine, at)) ? 0 : 1;
  ok(no === Math.ceil(mine.length / 97) && !leanVerify(k.pk, msg, mine.slice(1)), `key ${key} vector ${j}: a changed bit (${no} places) or length: no`);
  n++;
}
ok(n === 4, `${n} of their 4 vectors found`);
if (host) {
  const seed = randomBytes(32), msg = randomBytes(36);
  const [P, root, sig] = execFileSync(host, ["dev", hex(seed), hex(msg)], { encoding: "utf8", maxBuffer: 1 << 24 }).split(/\s+/);
  const k = leanKeygen(seed);
  ok(hex(k.pk) === P + root && hex(leanSign(k.sk, msg)) === sig, "the wedgie's signer, a random key and message: the same bytes");
}
console.log(bad ? `${bad} FAILED` : "all passed");
process.exit(bad ? 1 : 0);
