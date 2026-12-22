// Who still speaks for a wallet (lib/passkeyOwns.ts), on forks of Ethereum and Base: a wallet made on Ethereum only,
// its first signer replaced there, then its first setup deployed on Base by a stranger.
//   anvil --fork-url <Ethereum> --port 8551 &   anvil --fork-url <Base> --port 8552 &
//   NEXT_PUBLIC_CHAINS=1,8453 RPC_URL_1=http://127.0.0.1:8551 RPC_URL_8453=http://127.0.0.1:8552 npx tsx --conditions=react-server tools/owner-fork-check.mts
import { p256 } from "@noble/curves/nist.js";
import { type Address, createTestClient, encodeFunctionData, http, parseEther, publicActions, toHex, walletActions } from "viem";
import { abi, deploySafeCall, safeAddress, signerAddress } from "../lib/safe/core";
const { passkeyOwns } = await import("../lib/passkeyOwns");
let bad = 0;
const ok = (c: boolean, m: string) => {
  console.log((c ? "PASS " : "FAIL ") + m);
  if (!c) bad++;
};
const key = () => {
  const pub = p256.getPublicKey(p256.utils.randomSecretKey(), false);
  return signerAddress(toHex(pub.slice(1, 33)), toHex(pub.slice(33)));
};
const first = key(), next = key(), wallet = safeAddress(first);
const on = (port: number) => createTestClient({ mode: "anvil", transport: http(`http://127.0.0.1:${port}`) }).extend(publicActions).extend(walletActions);
const eth = on(8551), base = on(8552);
const deploy = async (c: typeof eth) => {
  const [from] = await c.getAddresses();
  const d = deploySafeCall(first);
  await c.waitForTransactionReceipt({ hash: await c.sendTransaction({ account: from, to: d.to, data: d.data, chain: null }) });
};
ok((await passkeyOwns(wallet, first)) === "yes", "deployed nowhere: its first signer");
ok((await passkeyOwns(wallet, next)) === "no", "deployed nowhere: not a stranger");
await deploy(eth);
ok((await passkeyOwns(wallet, first)) === "yes", "on Ethereum only: its first signer");
// the wallet replaces its signer (what a finished recovery does): swapOwner, sent as the wallet itself
await eth.setBalance({ address: wallet, value: parseEther("1") });
await eth.impersonateAccount({ address: wallet });
const swap = encodeFunctionData({ abi: abi.safe, functionName: "swapOwner", args: ["0x0000000000000000000000000000000000000001" as Address, first, next] });
await eth.waitForTransactionReceipt({ hash: await eth.sendTransaction({ account: wallet, to: wallet, data: swap, chain: null }) });
ok((await passkeyOwns(wallet, first)) === "no", "replaced on Ethereum, not on Base: the old passkey is out (review 12-12)");
ok((await passkeyOwns(wallet, next)) === "yes", "the new signer is in");
await deploy(base);
ok((await passkeyOwns(wallet, first)) === "no", "the first setup deployed on Base afterwards: the old passkey is still out");
console.log("the new signer, once Base has the first setup:", await passkeyOwns(wallet, next), "(Base decides: it must recover on Base too)");
process.exit(bad ? 1 : 0);
