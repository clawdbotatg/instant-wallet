// SLH-DSA helper for the forge tests (packages/foundry/test/safe/PQBoth.fork.t.sol, via vm.ffi). <prf32> stands in
// for a passkey's PRF secret.
//   node tools/pq-slh.mts pub  <prf32>            -> abi.encode(bytes16 seed, bytes16 root)
//   node tools/pq-slh.mts sign <prf32> <hash32>   -> the SLH-DSA signature (bytes)
//   node tools/pq-slh.mts addr <x> <y> <prf32>    -> abi.encode(address slh, address both)  (the app's own maths)
//   node tools/pq-slh.mts tied <chainId32> <both> <hash32> -> the app's slhHash (bytes32)
//   node tools/pq-slh.mts codes                   -> abi.encode(bytes slhCode, bytes bothCode, bytes ensureCode)
import { encodeAbiParameters, hexToBytes, toHex, type Hex } from "viem";
import { BOTH_CODE, ENSURE_CODE, SLH_CODE } from "../lib/safe/pq/codes.ts";
import { pqSignerAddress, slhAddress, slhHash, slhKeys, slhSign } from "../lib/safe/pq/slh.ts";

const [cmd, a, b, c] = process.argv.slice(2) as [string, Hex, Hex, Hex];
if (cmd === "pub") {
  const { pq } = slhKeys(hexToBytes(a));
  process.stdout.write(encodeAbiParameters([{ type: "bytes16" }, { type: "bytes16" }], [pq.seed, pq.root]));
} else if (cmd === "sign") {
  process.stdout.write(toHex(slhSign(slhKeys(hexToBytes(a)).secretKey, hexToBytes(b))));
} else if (cmd === "addr") {
  const { pq } = slhKeys(hexToBytes(c));
  process.stdout.write(encodeAbiParameters([{ type: "address" }, { type: "address" }], [slhAddress(pq), pqSignerAddress(a, b, pq)]));
} else if (cmd === "tied") {
  process.stdout.write(slhHash(Number(BigInt(a)), b, c));
} else if (cmd === "codes") {
  process.stdout.write(encodeAbiParameters([{ type: "bytes" }, { type: "bytes" }, { type: "bytes" }], [SLH_CODE, BOTH_CODE, ENSURE_CODE]));
} else {
  console.error("usage: pq-slh.mts pub|sign|addr|tied|codes …");
  process.exit(1);
}
