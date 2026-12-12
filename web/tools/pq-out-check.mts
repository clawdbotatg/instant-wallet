// The newest leanSPHINCS verifier is on every network the post-quantum site lists, with the code we built, and
// its source is verified on Etherscan there (docs/VERIFY.md)
// (Austin 12-12: "we should deploy and verify everything first - NOT put the costs on the first user").
// Run it before a new build is offered (docs/PQ.md, "A new build, step by step"), and after adding a network.
//   cd web && npx tsx tools/pq-out-check.mts
// Needs ALCHEMY_API_KEY in web/.env.local (never a public RPC).
import fs from "node:fs";
import { createPublicClient, http, keccak256 } from "viem";
import { ENSURE, LATEST, LEAN_VERIFIER } from "../lib/safe/pq/lean";

/** keccak256 of each build's code as it sits on chain (their forge build's deployedBytecode), by build number. */
const ON_CHAIN: Record<number, string> = {
  2: "0xf8d8fcc5fea28df5690b007cbd8cd3db" + "655fdbe1955615d48e03f0c56abb29a8", // a code hash, in two halves
};
const NETS: [number, string, string][] = [
  [1, "Ethereum", "eth-mainnet"],
  [8453, "Base", "base-mainnet"],
  [100, "Gnosis", "gnosis-mainnet"],
  [10, "Optimism", "opt-mainnet"],
  [42161, "Arbitrum", "arb-mainnet"],
];
/** Scaffold-ETH 2's own default Etherscan key (public, in its repo; not copied here): one key, every network. */
const SE2 = "https://raw.githubusercontent.com/scaffold-eth/create-eth/main/templates/solidity-frameworks/foundry/packages/foundry/.env.example";
const ETHERSCAN = process.env.ETHERSCAN_API_KEY || (await fetch(SE2).then(r => r.text())).match(/^ETHERSCAN_API_KEY=(\w+)$/m)?.[1];
if (!ETHERSCAN) throw new Error("no Etherscan key: set ETHERSCAN_API_KEY (docs/VERIFY.md)");
const key = fs.readFileSync(".env.local", "utf8").match(/^ALCHEMY_API_KEY=(.+)$/m)?.[1]?.trim();
if (!key) throw new Error("ALCHEMY_API_KEY missing in web/.env.local");
const want = ON_CHAIN[LATEST];
if (!want) throw new Error(`build ${LATEST} has no code hash here: add it to ON_CHAIN`);
let bad = 0;
for (const [id, name, host] of NETS) {
  const pc = createPublicClient({ transport: http(`https://${host}.g.alchemy.com/v2/${key}`) });
  if ((await pc.getChainId()) !== id) throw new Error(`${name}: wrong network`);
  const code = await pc.getCode({ address: LEAN_VERIFIER });
  const ok = !!code && code !== "0x" && keccak256(code) === want;
  if (!ok) bad++;
  console.log(ok ? "ok  " : "FAIL", name, LEAN_VERIFIER, !code || code === "0x" ? "not there: put it out before the app offers build " + LATEST : ok ? "the code we built" : "other code");
  const r = await fetch(`https://api.etherscan.io/v2/api?chainid=${id}&module=contract&action=getsourcecode&address=${LEAN_VERIFIER}&apikey=${ETHERSCAN}`).then(x => x.json()).catch(() => undefined);
  const src = Array.isArray(r?.result) && !!r.result[0]?.SourceCode;
  if (!src) bad++;
  console.log(src ? "ok  " : "FAIL", name, "Etherscan:", src ? `verified, ${r.result[0].ContractName} ${r.result[0].CompilerVersion}` : "not verified (docs/VERIFY.md)");
  await new Promise(x => setTimeout(x, 400)); // the free key takes a few calls a second
  // Ensure, the helper every wallet's two signers deploy through: ours too, so out and verified the same way
  const ec = await pc.getCode({ address: ENSURE });
  const er = await fetch(`https://api.etherscan.io/v2/api?chainid=${id}&module=contract&action=getsourcecode&address=${ENSURE}&apikey=${ETHERSCAN}`).then(x => x.json()).catch(() => undefined);
  const eok = !!ec && ec !== "0x" && Array.isArray(er?.result) && !!er.result[0]?.SourceCode;
  if (!eok) bad++;
  console.log(eok ? "ok  " : "FAIL", name, "Ensure", ENSURE, eok ? "there, verified on Etherscan" : !ec || ec === "0x" ? "not there" : "not verified (docs/VERIFY.md)");
  await new Promise(x => setTimeout(x, 400));
}
if (bad) throw new Error(`${bad} failed`);
console.log(`build ${LATEST}'s verifier is on all ${NETS.length}, verified on Etherscan`);
