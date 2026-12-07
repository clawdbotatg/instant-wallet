// SPHINCS- C13 helper for the forge tests (packages/foundry/test/safe/PQBoth.fork.t.sol, via vm.ffi). <prf32> stands
// in for a passkey's PRF secret. The signer is the site's own: the same WebAssembly file, the same key steps.
//   node tools/pq-c13.mts pub  <prf32>            -> abi.encode(bytes16 seed, bytes16 root)
//   node tools/pq-c13.mts sign <prf32> <hash32>   -> the C13 signature (bytes)
//   node tools/pq-c13.mts addr <x> <y> <prf32>    -> abi.encode(address verifier, address owner, address both)  (the app's own maths)
//   node tools/pq-c13.mts tied <chainId32> <both> <hash32> -> the app's slhHash (bytes32)
//   node tools/pq-c13.mts codes                   -> abi.encode(bytes c13Code, bytes ownerCode, bytes bothCode, bytes ensureCode)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { encodeAbiParameters, hexToBytes, type Hex } from "viem";
import { BOTH_CODE, C13_CODE, ENSURE_CODE, OWNER_CODE } from "../lib/safe/pq/codes.ts";
import { C13_VERIFIER, c13Address, pqSignerAddress, slhHash } from "../lib/safe/pq/c13.ts";
import { c13Keys, c13Sign, loadC13 } from "../lib/safe/pq/c13wasm.ts";

const [cmd, a, b, c] = process.argv.slice(2) as [string, Hex, Hex, Hex];
const keys = (prf: Hex) => {
  loadC13(readFileSync(fileURLToPath(new URL("../lib/safe/pq/wasm/sphincs_c13_signer_bg.wasm", import.meta.url))));
  return c13Keys(hexToBytes(prf));
};
if (cmd === "pub") {
  const { pq } = keys(a);
  process.stdout.write(encodeAbiParameters([{ type: "bytes16" }, { type: "bytes16" }], [pq.seed, pq.root]));
} else if (cmd === "sign") {
  process.stdout.write(c13Sign(keys(a).words, hexToBytes(b)));
} else if (cmd === "addr") {
  const { pq } = keys(c);
  process.stdout.write(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "address" }], [C13_VERIFIER, c13Address(pq), pqSignerAddress(a, b, pq)]));
} else if (cmd === "tied") {
  process.stdout.write(slhHash(Number(BigInt(a)), b, c));
} else if (cmd === "codes") {
  process.stdout.write(encodeAbiParameters([{ type: "bytes" }, { type: "bytes" }, { type: "bytes" }, { type: "bytes" }], [C13_CODE, OWNER_CODE, BOTH_CODE, ENSURE_CODE]));
} else {
  console.error("usage: pq-c13.mts pub|sign|addr|tied|codes …");
  process.exit(1);
}
