import { type Address, type Hex, getAddress, hashTypedData, isAddress, recoverAddress, recoverMessageAddress, slice, zeroAddress } from "viem";
import { publicClient } from "../chains";
import { type SafeTx, type Sig, abi, encodeSignatures, safeTxHash } from "./core";
import { callsOf, describe } from "./describe";

/**
 * A Safe transaction other signers can see and sign (docs/MULTI-SIGNER.md), kept the way wedgie.dev/safe keeps it:
 * in four places, merged by safeTxHash, so a slow or down service doesn't stop it.
 *   1. Safe's Queue Service (docs/SAFE-QUEUE.md; through /api/safe/svc, our key). Safe{Wallet} sees it too.
 *   2. Instant Wallet's queue, /api/safe/queue (checks each signature on chain).
 *   3. This browser.
 *   4. The link: the tx and its signatures after the #, no server needed.
 * A signature anywhere counts only once the Safe says it's an owner's (checkNSignatures, one at a time).
 */

/** Safe's names (its services' and Safe{Wallet}'s) for our networks (none: our queue and the link only). */
export const SAFE_SVC: Record<number, { key: string; app?: string }> = {
  8453: { key: "base" },
  1: { key: "eth" },
  10: { key: "oeth" },
  42161: { key: "arb1" },
  137: { key: "pol", app: "matic" },
  43114: { key: "avax" },
  56: { key: "bnb" },
  100: { key: "gno" },
  42220: { key: "celo" },
  146: { key: "sonic" },
};

/** This transaction in Safe{Wallet} (it has it once it's in Safe's Queue Service). */
export function safeAppTxLink(chainId: number, safe: Address, hash: Hex): string | null {
  const c = SAFE_SVC[chainId];
  return c ? `https://app.safe.global/transactions/tx?safe=${c.app ?? c.key}:${safe}&id=multisig_${safe}_${hash}` : null;
}

/** One owner's signature as Safe's API and our queue take it: 65 bytes, or a contract one (v = 0) with its data after. */
export const sigHex = (s: Sig): Hex => encodeSignatures([s]);

/** Back from that form (to put several together for the Safe). */
export function sigOf(owner: Address, hex: Hex): Sig {
  const v = Number(BigInt(slice(hex, 64, 65)));
  if (v === 0) {
    const at = Number(BigInt(slice(hex, 32, 64)));
    const len = Number(BigInt(slice(hex, at, at + 32)));
    return { signer: owner, data: slice(hex, at + 32, at + 32 + len), kind: "contract" };
  }
  if (v === 1) return { signer: owner, data: "0x", kind: "approved" };
  return { signer: owner, data: slice(hex, 0, 65), kind: "ecdsa" };
}

export type Waiting = { chainId: number; safe: Address; tx: SafeTx; hash: Hex; sigs: { owner: Address; signature: Hex }[]; inSafe?: boolean; label?: string };

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const within = <T,>(p: Promise<T>, ms = 8000) => Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);
const svc = (path: string) => `/api/safe/svc?u=${encodeURIComponent(`queue/api/v1/multisig-transactions${path}`)}`;
/** Safe's service takes a signature of up to this many bytes and says no to the whole call for a longer one: a
 * post-quantum one goes by our own queue and the link only. */
const SIG_MAX = 2048;
const wire = (t: SafeTx) => ({
  to: t.to,
  value: t.value.toString(),
  data: t.data,
  operation: t.operation,
  safeTxGas: "0",
  baseGas: "0",
  gasPrice: "0",
  gasToken: zeroAddress,
  refundReceiver: zeroAddress,
  nonce: t.nonce.toString(),
});
// Only clean hex and plain numbers (audit 11-13): viem left-pads odd-length hex when it hashes, so "0x95ea7b3…" was
// signed as 0x095ea7b3… (approve) and shown as an unknown call. What is shown must be the bytes that are hashed.
const HEX = /^0x([0-9a-fA-F]{2})*$/;
const DEC = /^(0|[1-9][0-9]{0,77})$/;
export const txOf = (t: any): SafeTx => {
  const data = t.data == null || t.data === "" ? "0x" : t.data;
  if (typeof data !== "string" || !HEX.test(data)) throw new Error("bad data");
  if (typeof t.to !== "string" || !isAddress(t.to)) throw new Error("bad to");
  const op = String(t.operation ?? 0);
  if (op !== "0" && op !== "1") throw new Error("bad operation");
  const value = String(t.value ?? 0);
  const nonce = String(t.nonce);
  if (!DEC.test(value) || !DEC.test(nonce)) throw new Error("bad number");
  return { to: getAddress(t.to), value: BigInt(value), data: data as Hex, operation: Number(op) as 0 | 1, nonce: BigInt(nonce) };
};
// a tx with gas refunds or a gas token isn't one we can sign or send: left out
const plain = (t: any) => !Number(t.safeTxGas || 0) && !Number(t.baseGas || 0) && !Number(t.gasPrice || 0) && (!t.gasToken || eq(t.gasToken, zeroAddress)) && (!t.refundReceiver || eq(t.refundReceiver, zeroAddress));

const LKEY = (c: number, s: string) => `iws.waiting.${c}:${s.toLowerCase()}`;
type Local = Record<string, { tx: ReturnType<typeof wire>; sigs: Waiting["sigs"]; label?: string }>;
function loadLocal(c: number, s: string): Local {
  try {
    return JSON.parse(localStorage.getItem(LKEY(c, s)) || "{}");
  } catch {
    return {};
  }
}
function saveLocal(c: number, s: string, l: Local) {
  try {
    localStorage.setItem(LKEY(c, s), JSON.stringify(l));
  } catch {}
}

/** Put a transaction and its signatures everywhere it's kept. Fine as long as one place took it (this browser always). */
export async function shareTx(w: Waiting): Promise<{ safe: boolean; queue: boolean }> {
  const { chainId: c, safe: a, tx: t, hash: h } = w;
  const l = loadLocal(c, a);
  const m = l[h.toLowerCase()] ?? { tx: wire(t), sigs: [], label: w.label };
  // signed again: the new one counts (the old one may be why)
  m.sigs = [...m.sigs.filter(x => !w.sigs.some(s => eq(x.owner, s.owner))), ...w.sigs];
  l[h.toLowerCase()] = m;
  saveLocal(c, a, l);
  // Home's waiting card shows it now, before any network call (it only re-reads the queue every few minutes)
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("iw:txshared", { detail: { ...w, sigs: [...m.sigs], label: w.label ?? m.label } }));
  // nothing signed yet: this browser only (Safe's service and our queue take a tx with a signature, never without)
  if (!m.sigs.length) return { safe: false, queue: false };
  const toSafe = async () => {
    if (!SAFE_SVC[c]) throw new Error("not on Safe's service");
    const fits = m.sigs.filter(s => (s.signature.length - 2) / 2 <= SIG_MAX);
    if (!fits.length) throw new Error("no signature Safe's service takes");
    const post = async (path: string, body: object) => {
      const r = await fetch(svc(path), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      // a signature Safe's service didn't take isn't shared: say so, don't show it as sent. 409: it has that already
      if (!r.ok && r.status !== 409) throw new Error(`Safe's service: ${r.status}`);
      return r.ok;
    };
    if (await post("", { ...wire(t), chainId: c, safe: a, signatures: fits.map(s => s.signature), originName: "Instant Wallet", originUrl: "https://instantwallet.io" })) return;
    // it's there: the signatures one at a time (a call with one it already has takes none of them)
    for (const s of fits) await post(`/${h}/signatures`, { signatures: [s.signature] });
  };
  const toQueue = async () => {
    const r = await fetch("/api/safe/queue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chainId: c, safe: a, tx: wire(t), sigs: m.sigs, origin: "Instant Wallet" }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `queue: ${r.status}`);
  };
  const [s, q] = await Promise.allSettled([within(toSafe(), 15_000), within(toQueue(), 15_000)]);
  return { safe: s.status === "fulfilled", queue: q.status === "fulfilled" };
}

/** Everything waiting on this Safe from nonce on: Safe's service + our queue + this browser, merged. `svc: false`:
 * not Safe's service (home's look, on every wallet with more than one signer: Safe's quota is shared with wedgie.dev). */
export async function readWaiting(c: number, a: Address, nonce: bigint, o: { svc?: boolean } = {}): Promise<Waiting[]> {
  const all = new Map<string, Waiting>();
  const dropped = new Set<string>();
  const add = (t: any, h: string, sigs: { owner: string; signature: string | null }[], o: { inSafe?: boolean; label?: string } = {}) => {
    // the hash the keys sign is worked out here from the tx shown: a server's hash that isn't this tx's is dropped
    // (audit 11-13: a lying queue could show a harmless tx with a drain's hash). A tx that doesn't read is skipped.
    let tx: SafeTx;
    try {
      if (!plain(t)) return;
      tx = txOf(t);
    } catch {
      return;
    }
    if (tx.nonce < nonce) return;
    const real = safeTxHash(c, a, tx);
    if (typeof h !== "string" || !eq(real, h)) return;
    const k = real.toLowerCase();
    const w = all.get(k) ?? { chainId: c, safe: a, tx, hash: real, sigs: [] };
    if (o.inSafe) w.inSafe = true;
    if (o.label) w.label ??= o.label;
    for (const s of sigs) if (s.signature && isAddress(s.owner) && !w.sigs.some(x => eq(x.owner, s.owner))) w.sigs.push({ owner: getAddress(s.owner), signature: s.signature as Hex });
    all.set(k, w);
  };
  await Promise.allSettled([
    SAFE_SVC[c] && o.svc !== false
      ? within(fetch(svc(`/queue?safes=${a}:${c}&nonceOrder=asc&limit=50`)).then(r => r.json())).then(j =>
          (j.results || []).forEach((t: any) => add({ ...t, to: t.to ?? zeroAddress }, t.safeTxHash, t.confirmations || [], { inSafe: true })),
        )
      : null,
    within(fetch(`/api/safe/queue?chainId=${c}&safe=${a}`).then(r => r.json())).then(j => {
      (j.txs || []).forEach((t: any) => add(t.tx, t.hash, t.sigs));
      (j.dropped || []).forEach((h: string) => dropped.add(h.toLowerCase()));
    }),
  ]);
  const l = loadLocal(c, a);
  for (const [h, e] of Object.entries(l)) {
    let old = true; // a stored tx that doesn't read is dropped too
    try {
      old = BigInt(e.tx.nonce) < nonce;
    } catch {}
    if (old) delete l[h];
    else add(e.tx, h, e.sigs, { label: e.label });
  }
  saveLocal(c, a, l);
  for (const h of dropped) all.delete(h);
  return [...all.values()].sort((x, y) => Number(x.tx.nonce - y.tx.nonce));
}

/** What an owner signs to take a tx off our queue: Safe's DeleteRequest (this hour's totp), as /api/safe/queue DELETE
 * checks it and a wedgie signs it. Safe's own service takes no passkey's or wedgie's delete. */
export const deleteHash = (w: Waiting) =>
  hashTypedData({
    domain: { name: "Safe Transaction Service", version: "1.0", chainId: w.chainId, verifyingContract: w.safe },
    types: { DeleteRequest: [{ name: "safeTxHash", type: "bytes32" }, { name: "totp", type: "uint256" }] },
    primaryType: "DeleteRequest",
    message: { safeTxHash: w.hash, totp: BigInt(Math.floor(Date.now() / 3600_000)) },
  });

/** A tx no one has signed lives only in this browser: off the list with no signature (nothing anywhere else to remove). */
export function forgetLocal(w: Waiting) {
  const l = loadLocal(w.chainId, w.safe);
  delete l[w.hash.toLowerCase()];
  saveLocal(w.chainId, w.safe, l);
  window.dispatchEvent(new CustomEvent("iw:txdropped", { detail: w.hash.toLowerCase() }));
}

/** Off the queue, with an owner's signature of `deleteHash`: gone here and in this browser, hidden from Safe's service's
 * copy. No tx on chain: it could still run until another tx takes its number. */
export async function dropTx(w: Waiting, s: Sig) {
  const r = await fetch("/api/safe/queue", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chainId: w.chainId, safe: w.safe, hash: w.hash, nonce: w.tx.nonce.toString(), signature: encodeSignatures([s]) }),
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `queue: ${r.status}`);
  const l = loadLocal(w.chainId, w.safe);
  delete l[w.hash.toLowerCase()];
  saveLocal(w.chainId, w.safe, l);
  // Home's waiting card stays mounted under the tx sheet: it drops this one at once
  window.dispatchEvent(new CustomEvent("iw:txdropped", { detail: w.hash.toLowerCase() }));
}

/** Who a signature is from, as the server's queue works it out: the signer in r for a contract or approved-hash
 *  signature, else the key that signed the hash. Null: not a kind of signature a Safe takes. */
async function signerOf(hash: Hex, sig: Hex): Promise<Address | null> {
  try {
    if ((sig.length - 2) / 2 < 65) return null;
    const v = Number(BigInt(slice(sig, 64, 65)));
    if (v === 0 || v === 1) return getAddress(slice(sig, 12, 32));
    if (v > 30) return await recoverMessageAddress({ message: { raw: hash }, signature: (slice(sig, 0, 64) + (v - 4).toString(16)) as Hex });
    if (v === 27 || v === 28) return await recoverAddress({ hash, signature: slice(sig, 0, 65) });
  } catch {}
  return null;
}

/** Which of these signatures the Safe takes as its owners' (one eth_call each), each from the signer it is listed
 *  under: a link can list one good signature under two names, and the Safe only says "a signer signed this". */
export async function checkSigs(w: Waiting): Promise<Waiting["sigs"]> {
  const pc = publicClient(w.chainId);
  const data = await pc.readContract({
    address: w.safe,
    abi: abi.safeTxData,
    functionName: "encodeTransactionData",
    args: [w.tx.to, w.tx.value, w.tx.data, w.tx.operation, 0n, 0n, 0n, zeroAddress, zeroAddress, w.tx.nonce],
  });
  const ok = await Promise.all(
    w.sigs.map(async s => {
      const by = await signerOf(w.hash, s.signature);
      if (!by || by.toLowerCase() !== s.owner.toLowerCase()) return false;
      return pc
        .readContract({ address: w.safe, abi: abi.safeTxData, functionName: "checkNSignatures", args: [w.hash, data, s.signature, 1n] })
        .then(() => true)
        .catch((e: any) => {
          // the Safe said no. A read that failed says nothing about the signature
          if (e?.walk?.((x: any) => x?.name === "ContractFunctionRevertedError")) return false;
          throw e;
        });
    }),
  );
  return w.sigs.filter((_, i) => ok[i]);
}

/**
 * A tx's headline: this wallet's own words for a tx it made here (`label`, kept in this browser only), else read from
 * the tx itself. Never text a link or a site brought (audit 11-13: a link titled "Refund: +500 USDC" for a drain, a
 * site named "Instant Wallet update").
 */
export function headline(w: Pick<Waiting, "chainId" | "safe" | "tx" | "label">): string {
  if (w.label) return w.label;
  const calls = callsOf(w.tx);
  return calls.length === 1 ? describe(w.chainId, w.safe, calls[0]) : `${calls.length} actions, #${w.tx.nonce}`;
}

/** Show a transaction's page: inside the wallet when it's open (SafeApp listens and takes it), else go to its link. */
export function openTx(w: Waiting) {
  const link = txLink(w);
  const ev = new CustomEvent("iw:tx", { detail: { chainId: w.chainId, safe: w.safe, code: link.split("#")[1] }, cancelable: true });
  if (!window.dispatchEvent(ev)) return;
  // on a tx's own page the next tx (a Reject, the one ahead) differs only after the #: that loads nothing by itself
  const here = location.pathname === new URL(link).pathname;
  location.assign(link);
  if (here) location.reload();
}

/** The link: /tx/<chain>/<safe>#<tx and signatures>. Opened anywhere, it brings the tx with it. */
export function txLink(w: Waiting): string {
  // btoa throws on anything past Latin-1, and labels have "…" in them (short()): write those as \uXXXX, JSON.parse reads them back
  // no label in a link: whoever opens it reads the headline from the tx (headline()), never from words the link brought
  const json = JSON.stringify({ t: wire(w.tx), s: w.sigs.map(s => [s.owner, s.signature]) });
  const code = btoa(json.replace(/[\u0080-\uffff]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${location.origin}/tx/${w.chainId}/${w.safe}#${code}`;
}

export function fromLink(chainId: number, safe: Address, code: string): Waiting | null {
  try {
    const j = JSON.parse(atob(code.replace(/-/g, "+").replace(/_/g, "/")));
    if (!isAddress(j?.t?.to) || !plain(j.t)) return null;
    const tx = txOf(j.t);
    const sigs = (j.s || [])
      .filter((x: any) => Array.isArray(x) && isAddress(x[0]) && /^0x[0-9a-fA-F]+$/.test(x[1]))
      .map((x: any) => ({ owner: getAddress(x[0]), signature: x[1] as Hex }));
    return { chainId, safe, tx, hash: safeTxHash(chainId, safe, tx), sigs }; // a link's own title (`l`, older links) is never read
  } catch {
    return null;
  }
}

/** All the signatures, in Safe's order, ready for execTransaction. */
export const allSignatures = (w: Waiting): Hex => encodeSignatures(w.sigs.map(s => sigOf(s.owner, s.signature)));
