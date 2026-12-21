// Does Safe's Queue Service (docs/SAFE-QUEUE.md) take our signers? Makes a throwaway 2-of-2 Safe on Base owned by a
// passkey-shaped key and a wedgie-shaped key (software P-256, the same envelopes), then tries every call we need on
// the real service. Real money: a deploy's gas on Base, under a cent. The Safe never holds anything; its waiting
// transactions send 0 ETH to itself and can't be removed (the last check says why).
//   RPC=<base rpc> FUNDER_KEY=0x… SAFE_API_KEY=… npx tsx tools/safe-queue-check.mts
// With IW=http://localhost:3177 (a running copy of the wallet) it goes through the app's own code and server instead
// (lib/safe/share.ts, /api/safe/svc, /api/safe/queue): share, sign, run on chain; again with Safe's service blocked; and
// taking one off the queue.
import { createHash } from "node:crypto";
import { p256 } from "@noble/curves/nist.js";
import { type Address, type Hex, createPublicClient, createWalletClient, encodeFunctionData, hashTypedData, http, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { FALLBACK_HANDLER, MULTICALL3, SAFE_FACTORY, SAFE_L2, VERIFIERS } from "../lib/safe/config";
import { type SafeTx, abi, deploySignerCall, encodeSignatures, encodeWebAuthn, safeTxHash, signerAddress } from "../lib/safe/core";

const CHAIN = 8453;
const pc = createPublicClient({ chain: base, transport: http(process.env.RPC) });
const funder = privateKeyToAccount(process.env.FUNDER_KEY as Hex);
const wc = createWalletClient({ chain: base, transport: http(process.env.RPC), account: funder });
const sha = (b: Uint8Array) => new Uint8Array(createHash("sha256").update(b).digest());
const hex = (b: Uint8Array) => ("0x" + Buffer.from(b).toString("hex")) as Hex;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const bytes = (h: Hex) => (h.length - 2) / 2;

function key(site: string, fields: string, verifiers: bigint) {
  const pk = p256.utils.randomSecretKey();
  const pub = p256.getPublicKey(pk, false);
  const x = hex(pub.slice(1, 33)), y = hex(pub.slice(33));
  const signer = signerAddress(x, y, verifiers);
  const sign = (h: Hex): Hex => {
    const auth = new Uint8Array([...sha(new TextEncoder().encode(site)), 5, 0, 0, 0, 0]);
    const json = `{"type":"webauthn.get","challenge":"${Buffer.from(h.slice(2), "hex").toString("base64url")}",${fields}}`;
    const s = p256.sign(sha(new Uint8Array([...auth, ...sha(new TextEncoder().encode(json))])), pk, { prehash: false, format: "compact" });
    const data = encodeWebAuthn({ authenticatorData: hex(auth), clientDataFields: fields, r: BigInt(hex(s.slice(0, 32))), s: BigInt(hex(s.slice(32))) });
    return encodeSignatures([{ signer, data, kind: "contract" }]);
  };
  return { signer, sign, deploy: deploySignerCall(x, y, verifiers) };
}
const passkey = key("instantwallet.io", '"origin":"https://instantwallet.io","crossOrigin":false', VERIFIERS);
const wedgie = key("wedgie.dev", '"origin":"https://wedgie.dev"', 0x100n << 160n);

const init = encodeFunctionData({ abi: abi.safe, functionName: "setup", args: [[passkey.signer, wedgie.signer], 2n, zeroAddress, "0x", FALLBACK_HANDLER, zeroAddress, 0n, zeroAddress] });
const make = { to: SAFE_FACTORY, data: encodeFunctionData({ abi: abi.factory, functionName: "createProxyWithNonce", args: [SAFE_L2, init, BigInt(Date.now())] }) };
const calls = [passkey.deploy, wedgie.deploy, make].map(c => ({ target: c.to, allowFailure: false, callData: c.data }));
const { result } = await pc.simulateContract({ address: MULTICALL3, abi: abi.multicall3, functionName: "aggregate3", args: [calls], account: funder });
const safe = (await import("viem")).getAddress(("0x" + result[2].returnData.slice(-40)) as Address);
const dh = await wc.writeContract({ address: MULTICALL3, abi: abi.multicall3, functionName: "aggregate3", args: [calls] });
const rc = await pc.waitForTransactionReceipt({ hash: dh });
console.log("safe", safe, "deploy", rc.status, dh, "\npasskey", passkey.signer, "\nwedgie ", wedgie.signer);
if (rc.status !== "success") process.exit(1);

if (process.env.IW) {
  const store = new Map<string, string>();
  const g = globalThis as any;
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  g.location = { origin: "https://instantwallet.io", hostname: "instantwallet.io" };
  g.window = { dispatchEvent: () => true, location: g.location };
  const real = globalThis.fetch;
  let blocked = false;
  g.fetch = (u: any, o?: any) => {
    if (typeof u !== "string" || !u.startsWith("/")) return real(u, o);
    return blocked && u.startsWith("/api/safe/svc") ? Promise.reject(new Error("blocked")) : real(process.env.IW + u, o);
  };
  const { allSignatures, deleteHash, dropTx, readWaiting, shareTx, sigOf } = await import("../lib/safe/share");
  let bad = 0;
  const say = (ok: boolean, what: string) => { if (!ok) bad++; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };
  const mk = (nonce: bigint, sigs: any[] = []) => { const tx: SafeTx = { to: safe, value: 0n, data: "0x", operation: 0, nonce }; return { chainId: CHAIN, safe, tx, hash: safeTxHash(CHAIN, safe, tx), sigs }; };
  const by = (k: typeof passkey, hash: Hex) => ({ owner: k.signer, signature: k.sign(hash) });
  const other = async (n: bigint) => (store.clear(), await readWaiting(CHAIN, safe, n));   // another person's browser
  const run = async (w: any) => {
    const t = w.tx as SafeTx;
    const hash = await wc.writeContract({ address: safe, abi: abi.safe, functionName: "execTransaction", args: [t.to, t.value, t.data, t.operation, 0n, 0n, 0n, zeroAddress, zeroAddress, allSignatures(w)] } as any);
    const r = await pc.waitForTransactionReceipt({ hash });
    say(r.status === "success", `#${t.nonce} ran on chain with the signatures the other browser read: ${hash}`);
  };
  await sleep(15_000);      // Safe's service takes a moment to see a new Safe
  for (const [n, off] of [[0n, false], [1n, true]] as const) {
    blocked = off;
    const how = off ? "Safe's service blocked" : "Safe's service on";
    const w = mk(n);
    let r = await shareTx({ ...w, sigs: [by(passkey, w.hash)] });
    say(r.queue && r.safe === !off, `${how}: the passkey shares #${n} (Safe's ${r.safe}, ours ${r.queue})`);
    let [got] = await other(n);
    say(got?.hash === w.hash && got.sigs.length === 1 && !!got.inSafe === !off, `${how}: another browser sees it`);
    r = await shareTx({ ...got, sigs: [...got.sigs, by(wedgie, w.hash)] });
    say(r.queue && r.safe === !off, `${how}: the wedgie adds its signature (Safe's ${r.safe}, ours ${r.queue})`);
    [got] = await other(n);
    say(got?.sigs.length === 2, `${how}: both signatures come back`);
    await run(got);
    await sleep(3000);
  }
  // off the queue: the passkey's delete (the old service's name), then one with the new name (a wallet on wedgie.dev)
  const w2 = mk(2n), w3 = mk(3n);
  await shareTx({ ...w2, sigs: [by(passkey, w2.hash)] });
  await shareTx({ ...w3, sigs: [by(passkey, w3.hash)] });
  say((await other(2n)).length === 2, "two more waiting");
  await dropTx(w2, sigOf(passkey.signer, passkey.sign(deleteHash(w2))));
  const name = hashTypedData({ domain: { name: "Safe Queue Service", version: "1.0", chainId: CHAIN, verifyingContract: safe }, types: { DeleteRequest: [{ name: "safeTxHash", type: "bytes32" }, { name: "totp", type: "uint256" }] }, primaryType: "DeleteRequest", message: { safeTxHash: w3.hash, totp: BigInt(Math.floor(Date.now() / 3600_000)) } });
  await dropTx(w3, sigOf(wedgie.signer, wedgie.sign(name)));
  say((await other(2n)).length === 0, "both taken off our queue: a delete with the old name, and one with the new");
  console.log(bad ? `${bad} failed` : "ok");
  process.exit(bad ? 1 : 0);
}

const auth = { "Content-Type": "application/json", Authorization: `Bearer ${process.env.SAFE_API_KEY}` };
async function call(method: string, path: string, body?: unknown) {
  const r = await fetch(`https://api.safe.global/${path}`, { method, headers: auth, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
  const t = await r.text();
  let j: any = t;
  try { j = JSON.parse(t); } catch {}
  await sleep(700);
  return { status: r.status, j };
}
const Q = "queue/api/v1", T = "tx-service/base/api/v1";
let bad = 0;
const say = (ok: boolean, what: string, r?: { status: number; j: any }) => {
  if (!ok) bad++;
  console.log(`${ok ? "PASS" : "FAIL"} ${what}${r ? ` [${r.status}]${ok ? "" : " " + JSON.stringify(r.j).slice(0, 400)}` : ""}`);
};
const until = async (f: () => Promise<{ status: number; j: any }>, good: (r: { status: number; j: any }) => boolean) => {
  let r = await f();
  for (let i = 0; i < 12 && !good(r); i++) await sleep(4000), (r = await f());
  return r;
};
const tx = (nonce: bigint): SafeTx => ({ to: safe, value: 0n, data: "0x", operation: 0, nonce });
const wire = (t: SafeTx) => ({ to: t.to, value: "0", data: t.data, operation: 0, safeTxGas: "0", baseGas: "0", gasPrice: "0", gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: t.nonce.toString() });
const h = (n: bigint) => safeTxHash(CHAIN, safe, tx(n));
const propose = (n: bigint, signatures: Hex[]) => call("POST", `${Q}/multisig-transactions`, { ...wire(tx(n)), chainId: CHAIN, safe, signatures, originName: "Instant Wallet", originUrl: "https://instantwallet.io" });
const owners = (r: any) => (r.j?.confirmations ?? []).map((c: any) => c.owner?.toLowerCase());
const both = (r: any) => [passkey, wedgie].every(k => owners(r).includes(k.signer.toLowerCase()));

console.log(`signature sizes: passkey ${bytes(passkey.sign(h(0n)))}, wedgie ${bytes(wedgie.sign(h(0n)))} bytes`);
let r = await call("GET", `${Q}/multisig-transactions/${h(0n)}`);
say(r.status === 404, "a hash it doesn't have is a 404", r);
// a new Safe takes the service a moment to see
r = await until(() => propose(0n, [passkey.sign(h(0n))]), x => x.status === 201);
say(r.status === 201 && r.j.safeTxHash === h(0n), "a passkey proposes (first signature)", r);
r = await call("POST", `${Q}/multisig-transactions/${h(0n)}/signatures`, { signatures: [wedgie.sign(h(0n))] });
say(r.status === 201, "a wedgie adds its signature", r);
r = await call("GET", `${Q}/multisig-transactions/${h(0n)}`);
say(r.status === 200 && both(r), "both signatures are on it", r);
const sigBack = r.j?.confirmations?.find((c: any) => c.owner.toLowerCase() === passkey.signer.toLowerCase())?.signature;
say(sigBack?.toLowerCase() === passkey.sign(h(0n)).toLowerCase() || bytes(sigBack ?? "0x") === bytes(passkey.sign(h(0n))), `the signature comes back whole (${bytes(sigBack ?? "0x")} bytes)`);
r = await propose(1n, [wedgie.sign(h(1n))]);
say(r.status === 201, "a wedgie proposes (first signature)", r);
r = await propose(2n, [passkey.sign(h(2n)), wedgie.sign(h(2n))]);
say(r.status === 201, "both signatures in one call", r);
r = await propose(2n, [passkey.sign(h(2n))]);
say(r.status === 409, "the same one again is a 409", r);
r = await call("GET", `${Q}/multisig-transactions/queue?safes=${safe}:${CHAIN}&nonceOrder=asc`);
say(r.status === 200 && r.j.results?.length === 3, "the waiting list has all three", r);
console.log("one row's fields:", Object.keys(r.j.results?.[0] ?? {}).join(" "));
// the two services copy each other until 19 January
r = await until(() => call("GET", `${T}/multisig-transactions/${h(2n)}/`), x => x.status === 200 && both(x));
say(r.status === 200 && both(r), "new → old: the old service has it too", r);
const first = passkey.sign(h(3n));
r = await call("POST", `${T}/safes/${safe}/multisig-transactions/`, { ...wire(tx(3n)), contractTransactionHash: h(3n), sender: passkey.signer, signature: first, origin: "Instant Wallet" });
say(r.status === 201, "the old service still takes one", r);
r = await until(() => call("GET", `${Q}/multisig-transactions/${h(3n)}`), x => x.status === 200 && owners(x).length > 0);
say(r.status === 200 && owners(r).length > 0, "old → new: the new service has it too", r);
// a post-quantum signature (pq branch) is over the 2048 bytes one entry may be: what does it say?
const big = encodeSignatures([{ signer: passkey.signer, data: `0x${"11".repeat(6600)}`, kind: "contract" }]);
r = await propose(4n, [big]);
console.log(`INFO a ${bytes(big)}-byte signature: [${r.status}] ${JSON.stringify(r.j).slice(0, 220)}`);
// delete: the guide says a contract signature isn't taken
const del = hashTypedData({
  domain: { name: "Safe Queue Service", version: "1.0", chainId: CHAIN, verifyingContract: safe },
  types: { DeleteRequest: [{ name: "safeTxHash", type: "bytes32" }, { name: "totp", type: "uint256" }] },
  primaryType: "DeleteRequest",
  message: { safeTxHash: h(1n), totp: BigInt(Math.floor(Date.now() / 3600_000)) },
});
r = await call("DELETE", `${Q}/multisig-transactions/${h(1n)}`, { signature: wedgie.sign(del) });
console.log(`INFO a wedgie deletes its own proposal: [${r.status}] ${JSON.stringify(r.j).slice(0, 220)}`);
// Revoke's fallback (lib/safe/approvals.ts) reads executed ones: which path stays?
const DAO = "0xeF899e80aA814ab8D8e232f9Ed6403A633C727ec";
for (const p of [`safes/${DAO}/multisig-transactions/?executed=true&limit=2`, `safes/${DAO}/all-transactions/?limit=2`]) {
  r = await call("GET", `${T}/${p}`);
  console.log(`INFO old service, ${p.split("/")[2]}: [${r.status}] ${r.j?.results?.length ?? 0} rows; first has data: ${"data" in (r.j?.results?.[0] ?? {})}`);
}
console.log(bad ? `${bad} failed` : "ok");
process.exit(bad ? 1 : 0);
