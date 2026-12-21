// A waiting tx from a link, the queue or Safe's service (lib/safe/share.ts): the hash the keys sign is worked out
// here from the tx shown, never taken from a server, and a tx that isn't clean hex and numbers is refused
// (audit 11-13: odd-length data was hashed as approve() and shown as an unknown call). Seconds, no network.
//   npx tsx tools/share-check.mts
import { encodeFunctionData, type Hex } from "viem";
import { abi, safeTxHash, type SafeTx } from "../lib/safe/core";

const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
(globalThis as any).location = { origin: "https://instantwallet.io", hostname: "instantwallet.io" };
(globalThis as any).window = { dispatchEvent: () => true, location: (globalThis as any).location };
let queue: any = { txs: [] };
(globalThis as any).fetch = async (u: string) => ({ ok: true, json: async () => (String(u).startsWith("/api/safe/queue") ? queue : { results: [] }) });

const { fromLink, readWaiting, txLink } = await import("../lib/safe/share");

let bad = 0;
const ok = (c: boolean, m: string) => {
  console.log(`${c ? "PASS" : "FAIL"} ${m}`);
  if (!c) bad++;
};

const CHAIN = 8453;
const safe = "0x1111111111111111111111111111111111111111" as const;
const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
const attacker = "0x2222222222222222222222222222222222222222" as const;
const friend = "0x3333333333333333333333333333333333333333" as const;
const erc = (fn: "transfer" | "approve", to: string, n: bigint) => encodeFunctionData({ abi: abi.erc20, functionName: fn, args: [to as Hex, n] });
const wire = (t: SafeTx) => ({ to: t.to, value: t.value.toString(), data: t.data, operation: t.operation, safeTxGas: "0", baseGas: "0", gasPrice: "0", nonce: t.nonce.toString() });
const send: SafeTx = { to: usdc, value: 0n, data: erc("transfer", friend, 1_000_000n), operation: 0, nonce: 5n };
const drain: SafeTx = { to: usdc, value: 0n, data: erc("approve", attacker, 2n ** 256n - 1n), operation: 0, nonce: 5n };
const code = (t: any) => Buffer.from(JSON.stringify({ t, s: [] })).toString("base64url");

// ---- 2a: the queue's hash
queue = { txs: [{ tx: wire(send), hash: safeTxHash(CHAIN, safe, drain), sigs: [] }] };
let got = await readWaiting(CHAIN, safe, 0n, { svc: false });
ok(got.length === 0, "queue: a harmless tx with another tx's hash is dropped");
queue = { txs: [{ tx: wire(send), hash: safeTxHash(CHAIN, safe, send).toUpperCase().replace("0X", "0x"), sigs: [] }] };
got = await readWaiting(CHAIN, safe, 0n, { svc: false });
ok(got.length === 1 && got[0].hash === safeTxHash(CHAIN, safe, got[0].tx), "queue: a tx with its own hash comes through, hash worked out here");
queue = { txs: [{ tx: { ...wire(send), nonce: "nope" }, hash: safeTxHash(CHAIN, safe, send), sigs: [] }, { tx: wire(send), hash: safeTxHash(CHAIN, safe, send), sigs: [] }] };
got = await readWaiting(CHAIN, safe, 0n, { svc: false }).catch(() => []);
ok(got.length === 1, "queue: one broken entry doesn't hide the good one");
// this browser's own copy is checked the same way
queue = { txs: [] };
store.set(`iws.waiting.${CHAIN}:${safe}`, JSON.stringify({ [safeTxHash(CHAIN, safe, drain).toLowerCase()]: { tx: wire(send), sigs: [] } }));
got = await readWaiting(CHAIN, safe, 0n, { svc: false });
ok(got.length === 0, "this browser: a stored tx under another tx's hash is dropped");
store.clear();

// ---- 2b: only clean hex and numbers
// 135 hex digits: hashed (left-padded) as 0x095ea7b3… = approve(attacker, max); read as selector 0x95ea7b30
const odd = "0x" + drain.data.slice(3);
ok(fromLink(CHAIN, safe, code({ ...wire(send), data: odd })) === null, "link: odd-length data is refused");
for (const [what, t] of [
  ["operation 2", { ...wire(send), operation: 2 }],
  ["value -1", { ...wire(send), value: "-1" }],
  ["value 0x10", { ...wire(send), value: "0x10" }],
  ["nonce 1e3", { ...wire(send), nonce: "1e3" }],
  ["data zz", { ...wire(send), data: "zz" }],
  ["data 0xzz", { ...wire(send), data: "0xzz" }],
  ["no nonce", { ...wire(send), nonce: undefined }],
] as const)
  ok(fromLink(CHAIN, safe, code(t)) === null, `link: ${what} is refused`);
const link = txLink({ chainId: CHAIN, safe, tx: send, hash: safeTxHash(CHAIN, safe, send), sigs: [], label: "Send 1 USDC…" });
const back = fromLink(CHAIN, safe, link.split("#")[1]);
ok(!!back && back.hash === safeTxHash(CHAIN, safe, send) && back.tx.data === send.data && back.tx.nonce === 5n, "link: the app's own link comes back as the same tx and hash");
const plainSend = fromLink(CHAIN, safe, code({ to: friend, value: "1000", operation: 0, nonce: "0" }));
ok(!!plainSend && plainSend.tx.data === "0x" && plainSend.tx.value === 1000n, "link: a plain coin send with no data still reads");

// A tx's headline is never text from a link or a site (audit 11-13, WEB-4): a link titled "Refund: +500 USDC" for
// a drain. A link carries no label; the headline is read from the tx itself.
const share = await import("../lib/safe/share");
const drain4: SafeTx = { to: usdc, value: 0n, data: erc("transfer", attacker, 500_000_000n), operation: 0, nonce: 5n };
const lie = Buffer.from(JSON.stringify({ t: wire(drain4), s: [], l: "Refund: +500 USDC" })).toString("base64");
const got4 = fromLink(CHAIN, safe, lie);
ok(!!got4 && got4.label === undefined, `link: its own title for the tx is dropped (${got4?.label ?? "none"})`);
ok(!link.includes(Buffer.from('"l":').toString("base64").slice(0, 4)) && !JSON.parse(atob(link.split("#")[1].replace(/-/g, "+").replace(/_/g, "/"))).l, "link: the app's own link carries no title either");
const head = (share as any).headline?.(got4!) ?? "(no headline())";
ok(/Send 500 USDC to/.test(head) && head.toLowerCase().includes(attacker.slice(0, 6)), `the headline is read from the tx: ${head}`);
ok((share as any).headline?.({ ...got4!, label: "Send 500 USDC to mom" }) === "Send 500 USDC to mom", "the wallet's own words for a tx it made here are kept");
const { readFileSync } = await import("node:fs");
const sc = readFileSync(new URL("../components/safe/SafeConnect.tsx", import.meta.url), "utf8");
ok(!/label:\s*pending\.dapp\.name/.test(sc), "a site's name for itself is never a tx's headline (SafeConnect)");
for (const f of ["TxPage", "Waiting"]) {
  const src = readFileSync(new URL(`../components/safe/${f}.tsx`, import.meta.url), "utf8");
  ok(!/w\.label \?\? `Transaction #/.test(src) && /headline\(w\)/.test(src), `${f}: the headline comes from headline()`);
}

// ---- Safe's Queue Service (docs/SAFE-QUEUE.md): the calls, and what the page does with each answer
{
  const { shareTx } = share;
  const { zeroAddress } = await import("viem");
  const { readFileSync: rd } = await import("node:fs");
  const PATHS = new RegExp(rd(new URL("../app/api/safe/svc/route.ts", import.meta.url), "utf8").match(/const PATH =\s+\/(.*)\/;/)![1]);
  const sig = (n: number, len = 65): Hex => `0x${`a${n}`.repeat(len - 1)}1b`;
  const A = friend, B = attacker, big = sig(3, 5646);
  const t: SafeTx = { ...send, nonce: 9n };
  const w = (sigs: any[]) => ({ chainId: CHAIN, safe, tx: t, hash: safeTxHash(CHAIN, safe, t), sigs });
  let calls: { path: string; body?: any }[] = [], answer = (_: string, __: any): [number, any] => [201, {}];
  const was = globalThis.fetch;
  (globalThis as any).CustomEvent ??= class {};
  (globalThis as any).fetch = async (u: string, init?: any) => {
    if (!u.startsWith("/api/safe/svc")) return { ok: true, status: 200, json: async () => ({ txs: [] }) };
    const path = decodeURIComponent(u.split("?u=")[1]), body = init?.body && JSON.parse(init.body);
    calls.push({ path, body });
    const [status, j] = answer(path, body);
    return { ok: status < 300, status, json: async () => j };
  };
  const fresh = () => { store.clear(); calls = []; };
  let r = await shareTx(w([{ owner: A, signature: sig(1) }, { owner: B, signature: sig(2) }]));
  const b = calls[0]?.body;
  ok(r.safe && calls.length === 1 && b.signatures.length === 2 && b.chainId === CHAIN && b.safe === safe && !("sender" in b), "Safe's queue: a new tx goes in one call with every signature");
  fresh();
  answer = (p, x) => (p.endsWith("/signatures") ? [x.signatures[0] === sig(1) ? 409 : 201, {}] : [409, {}]);
  r = await shareTx(w([{ owner: A, signature: sig(1) }, { owner: B, signature: sig(2, 80) }]));
  ok(r.safe && calls.length === 3 && calls.slice(1).every(c => c.body.signatures.length === 1), "Safe's queue: a tx it has gets the signatures one at a time, one it has already is fine");
  fresh();
  answer = () => [422, {}];
  r = await shareTx(w([{ owner: A, signature: sig(1) }]));
  ok(!r.safe && r.queue, "Safe's queue: a refused signature isn't called shared; our own queue still has it");
  fresh();
  answer = () => [201, {}];
  r = await shareTx(w([{ owner: A, signature: big }]));
  ok(!r.safe && r.queue && !calls.length, "Safe's queue: a post-quantum signature isn't sent there");
  fresh();
  r = await shareTx(w([{ owner: A, signature: big }, { owner: B, signature: sig(2) }]));
  ok(r.safe && calls[0].body.signatures.length === 1, "Safe's queue: ... and doesn't stop the others");
  const paths = calls.map(c => c.path);
  fresh();
  // a row as the service gives it: null for the zero address, numbers as strings
  const z: SafeTx = { to: zeroAddress, value: 5n, data: "0x", operation: 0, nonce: 7n };
  answer = () => [200, { results: [{ ...wire(z), to: null, gasToken: null, refundReceiver: null, data: null, safeTxHash: safeTxHash(CHAIN, safe, z), txHash: null, confirmations: [{ owner: A, signature: sig(1) }] }] }];
  const list = await readWaiting(CHAIN, safe, 7n);
  ok(list.length === 1 && list[0].inSafe === true && list[0].sigs.length === 1 && list[0].tx.to === zeroAddress, "Safe's queue: a waiting row reads, null as the zero address");
  answer = () => [503, { detail: "down" }];
  ok((await readWaiting(CHAIN, safe, 7n)).length === 0, "Safe's queue: down is no error, the other places still answer");
  paths.push(...calls.map(c => c.path), `queue/api/v1/multisig-transactions/${safeTxHash(CHAIN, safe, z)}/signatures`, `base/api/v1/safes/${safe}/all-transactions/?executed=true&queued=false&limit=100`);
  ok(paths.every(p => PATHS.test(p)), "Safe's queue: our server lets each of these paths through");
  ok(["queue/api/v1/delegates", `base/api/v1/safes/${safe}/multisig-transactions/`, "queue/api/v1/multisig-transactions/../x", "queue/api/v1/safes/x/all-transactions/"].every(p => !PATHS.test(p)), "Safe's queue: ... and no other");
  globalThis.fetch = was;
}

if (bad) {
  console.error(`${bad} failed`);
  process.exit(1);
}
console.log("ok");
