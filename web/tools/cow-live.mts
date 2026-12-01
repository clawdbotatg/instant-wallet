// Does CoW fill an order from one of our Safes with NO gas coin and no relay? Live, a few cents.
// A raw P-256 key stands in for the passkey (as safe-live.mts). The Safe wraps a little ETH (through the live relay,
// which also deploys it), then sells the WETH on CoW: the order is signed off chain (ERC-1271), and the approval is a
// signed Safe transaction the solver runs as the order's pre-hook. The fee comes out of what is sold.
//   CHAIN=8453 (or 100, WRAP=300000000000000000) APP=https://instantwallet.io FUNDER_KEY_FILE=~/.instant-wallet-funder.key npx tsx tools/cow-live.mts
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { p256 } from "@noble/curves/nist.js";
import { createPublicClient, createWalletClient, encodeFunctionData, formatEther, formatUnits, hashTypedData, http, keccak256, parseAbi, toHex, zeroAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base, gnosis } from "viem/chains";
import { COW_VALID_S, cowAppData, cowApproveTx, cowDigest } from "../lib/safe/cow";
import { batch, encodeSignatures, encodeWebAuthn, execData, safeAddress, safeMessageHash, safeTxHash, signerAddress, transfer } from "../lib/safe/core";

const APP = process.env.APP || "https://instantwallet.io";
const CHAIN = Number(process.env.CHAIN || 8453);
const NET = ({ 8453: { cow: "base", alchemy: "base-mainnet", chain: base, wrapped: "0x4200000000000000000000000000000000000006", buy: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }, 100: { cow: "xdai", alchemy: "gnosis-mainnet", chain: gnosis, wrapped: "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d", buy: "0x420CA0f9B9b604cE0fd9C18EF134C705e5Fa3430" } } as const)[CHAIN as 8453 | 100];
const COW = `https://api.cow.fi/${NET.cow}/api/v1`;
const env = Object.fromEntries(fs.readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n").filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]));
const RPC = `https://${NET.alchemy}.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY || env.ALCHEMY_API_KEY}`;
const pc = createPublicClient({ chain: NET.chain, transport: http(RPC) });
const funder = privateKeyToAccount(fs.readFileSync((process.env.FUNDER_KEY_FILE || "~/.instant-wallet-funder.key").replace(/^~/, os.homedir()), "utf8").trim() as Hex);
const wc = createWalletClient({ chain: NET.chain, transport: http(RPC), account: funder });
const sha = (b: Uint8Array) => new Uint8Array(createHash("sha256").update(b).digest());
const hex = (b: Uint8Array) => ("0x" + Buffer.from(b).toString("hex")) as Hex;
const WETH: Address = NET.wrapped, USDC: Address = NET.buy; // the network's wrapped coin is sold, for USDC (Base) or EURe (Gnosis)
const VAULT_RELAYER: Address = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110";
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function approve(address,uint256)", "function allowance(address,address) view returns (uint256)"]);

const pk = p256.utils.randomSecretKey();
const pub = p256.getPublicKey(pk, false);
const x = hex(pub.slice(1, 33)), y = hex(pub.slice(33));
const signer = signerAddress(x, y), safe = safeAddress(signer);
console.log("safe", safe);
const passkey = (h: Hex) => {
  const authData = new Uint8Array([...sha(new TextEncoder().encode("instantwallet.io")), 5, 0, 0, 0, 1]);
  const fields = '"origin":"https://instantwallet.io","crossOrigin":false';
  const json = `{"type":"webauthn.get","challenge":"${Buffer.from(h.slice(2), "hex").toString("base64url")}",${fields}}`;
  const sig = p256.sign(sha(new Uint8Array([...authData, ...sha(new TextEncoder().encode(json))])), pk, { prehash: false, format: "compact" });
  return encodeSignatures([{ signer, kind: "contract", data: encodeWebAuthn({ authenticatorData: hex(authData), clientDataFields: fields, r: BigInt(hex(sig.slice(0, 32))), s: BigInt(hex(sig.slice(32))) }) }]);
};

// 1. fund it, then one relayed tx: wrap some ETH (the relay deploys the Safe), fee in ETH. Nothing but dust is left.
const q = await fetch(`${APP}/api/safe/relay?chainId=${CHAIN}&kind=first`).then(r => r.json());
if (q.error) throw new Error(q.error);
const wrap = BigInt(process.env.WRAP || 250_000_000_000_000n); // 0.00025 ETH
const fh = await wc.sendTransaction({ to: safe, value: wrap + BigInt(q.feeEth) });
await pc.waitForTransactionReceipt({ hash: fh });
console.log("funded", formatEther(wrap + BigInt(q.feeEth)), "ETH");
await new Promise(r => setTimeout(r, 8000));
const t0 = batch([{ to: WETH, value: wrap, data: "0xd0e30db0" }, transfer(zeroAddress, q.relayer, BigInt(q.feeEth))], 0n);
const res = await fetch(`${APP}/api/safe/relay`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ chainId: CHAIN, kind: "exec", safe, tx: t0, signatures: passkey(safeTxHash(CHAIN, safe, t0)), deploy: { x, y } }, (_, v) => (typeof v === "bigint" ? v.toString() : v)) }).then(r => r.json());
if (!res.hash) throw new Error("relay: " + JSON.stringify(res));
await pc.waitForTransactionReceipt({ hash: res.hash });
const bal = () => Promise.all([pc.getBalance({ address: safe }), pc.readContract({ address: WETH, abi: erc20, functionName: "balanceOf", args: [safe] }), pc.readContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [safe] })]);
await new Promise(r => setTimeout(r, 4000));
let [eth, weth, usdc] = await bal();
console.log("wrapped", res.hash, "| ETH", formatEther(eth), "WETH", formatEther(weth), "USDC", formatUnits(usdc, 6));

// 2. the approval: a signed Safe tx (exactly what is sold, to CoW's vault relayer), run by the solver as a pre-hook
const t1 = cowApproveTx(WETH, weth, 1n);
const { json: appData, hash: appDataHash } = cowAppData(safe, execData(t1, passkey(safeTxHash(CHAIN, safe, t1))));

// 3. quote, sign the order (ERC-1271: the Safe's fallback handler checks the passkey), post it
const cow = async (path: string, body?: unknown) => {
  const r = await fetch(COW + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const txt = await r.text();
  if (!r.ok) throw new Error(`CoW ${path}: ${r.status} ${txt.slice(0, 600)}`);
  return JSON.parse(txt);
};
const quote = await cow("/quote", { sellToken: WETH, buyToken: USDC, from: safe, receiver: safe, sellAmountBeforeFee: weth.toString(), kind: "sell", signingScheme: "eip1271", onchainOrder: false, appData, appDataHash, priceQuality: "optimal" });
const Q = quote.quote;
console.log("quote: sell", formatEther(BigInt(Q.sellAmount) + BigInt(Q.feeAmount)), "WETH (fee", formatEther(BigInt(Q.feeAmount)), ") for", formatUnits(BigInt(Q.buyAmount), 6), "USDC");
const order = { sellToken: WETH, buyToken: USDC, receiver: safe, sellAmount: weth, buyAmount: (BigInt(Q.buyAmount) * 99n) / 100n, validTo: Math.floor(Date.now() / 1000) + COW_VALID_S, appData: appDataHash };
const digest = cowDigest(CHAIN, order);
const signature = passkey(safeMessageHash(CHAIN, safe, digest));
const uid = await cow("/orders", { ...order, sellAmount: order.sellAmount.toString(), buyAmount: order.buyAmount.toString(), feeAmount: "0", kind: "sell", partiallyFillable: false, sellTokenBalance: "erc20", buyTokenBalance: "erc20", appData, appDataHash, signingScheme: "eip1271", signature, from: safe, quoteId: quote.id });
console.log("order", uid);

// 4. wait for it
for (let i = 0; i < 80; i++) {
  await new Promise(r => setTimeout(r, 5000));
  const o = await cow(`/orders/${uid}`);
  if (i % 4 === 0 || o.status !== "open") console.log(i * 5, "s", o.status);
  if (o.status !== "open") break;
}
[eth, weth, usdc] = await bal();
console.log("after | ETH", formatEther(eth), "WETH", formatEther(weth), "USDC", formatUnits(usdc, 6), "| allowance left", (await pc.readContract({ address: WETH, abi: erc20, functionName: "allowance", args: [safe, VAULT_RELAYER] })).toString());
console.log(weth === 0n && usdc > 0n ? "PASS sold with no gas coin and no relay" : "FAIL");
