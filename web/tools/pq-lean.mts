// leanSPHINCS helper for the forge tests (packages/foundry/test/safe/PQBoth.fork.t.sol, via vm.ffi). <prf32> stands
// in for a passkey's PRF secret. The signer is the site's own: the same code, the same key steps.
//   tsx tools/pq-lean.mts pub  <prf32>            -> abi.encode(bytes18 seed, bytes18 root)
//   tsx tools/pq-lean.mts sign <prf32> <hash32>   -> the leanSPHINCS signature (bytes)
//   tsx tools/pq-lean.mts addr <x> <y> <prf32>    -> abi.encode(address verifier, address key, address both)  (the app's own maths, the first build of the verifier)
//   tsx tools/pq-lean.mts addr1 <x> <y> <prf32>   -> the same on the newest build
//   tsx tools/pq-lean.mts tied <chainId32> <both> <hash32> -> the app's slhHash (bytes32)
//   tsx tools/pq-lean.mts codes                   -> abi.encode(bytes leanCode, bytes keyCode, bytes bothCode, bytes ensureCode)  (leanCode: the first build)
//   tsx tools/pq-lean.mts codes1                  -> abi.encode(bytes leanCode, uint256 its number)  (the newest build)
// A key takes about 3 s to make, so each is kept in the system's temp folder (a test key: never a real one).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeAbiParameters, hexToBytes, type Hex } from "viem";
import { BOTH_CODE, ENSURE_CODE, KEY_CODE } from "../lib/safe/pq/codes.ts";
import { LATEST, LEAN_CODES, leanKeyAddress, leanVerifier, onVer, pqSignerAddress, slhHash } from "../lib/safe/pq/lean.ts";
import { leanKeys, leanSignHash } from "../lib/safe/pq/leanKeys.ts";

const [cmd, a, b, c] = process.argv.slice(2) as [string, Hex, Hex, Hex];
const pubOf = (prf: Hex) => {
  const f = join(tmpdir(), `iw-pq-lean-test-pub-${prf.slice(2, 18)}.json`);
  if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8")) as { seed: Hex; root: Hex };
  const { pq } = leanKeys(hexToBytes(prf));
  writeFileSync(f, JSON.stringify(pq));
  return pq;
};
if (cmd === "pub") {
  const pq = pubOf(a);
  process.stdout.write(encodeAbiParameters([{ type: "bytes18" }, { type: "bytes18" }], [pq.seed, pq.root]));
} else if (cmd === "sign") {
  process.stdout.write(leanSignHash(leanKeys(hexToBytes(a)), hexToBytes(b)));
} else if (cmd === "addr" || cmd === "addr1") {
  const v = cmd === "addr" ? 0 : LATEST;
  const pq = onVer(pubOf(c), v);
  process.stdout.write(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "address" }], [leanVerifier(v), leanKeyAddress(pq), pqSignerAddress(a, b, pq)]));
} else if (cmd === "tied") {
  process.stdout.write(slhHash(Number(BigInt(a)), b, c));
} else if (cmd === "codes") {
  process.stdout.write(encodeAbiParameters([{ type: "bytes" }, { type: "bytes" }, { type: "bytes" }, { type: "bytes" }], [LEAN_CODES[0], KEY_CODE, BOTH_CODE, ENSURE_CODE]));
} else if (cmd === "codes1") {
  process.stdout.write(encodeAbiParameters([{ type: "bytes" }, { type: "uint256" }], [LEAN_CODES[LATEST], BigInt(LATEST)]));
} else {
  console.error("usage: pq-lean.mts pub|sign|addr|addr1|tied|codes|codes1 …");
  process.exit(1);
}
