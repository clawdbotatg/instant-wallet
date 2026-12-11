import { type Address, type Hash, type Hex, zeroAddress } from "viem";
import { chainById, codeOnce, publicClient } from "../chains";
import { relayJson } from "./relayFund";
import {
  type Call,
  type SafeTx,
  type Sig,
  abi,
  batch,
  encodeSignatures,
  execData,
  feeAllowanceCalls,
  moduleTxHash,
  rolesAddress,
  rolesSpendCall,
  safeTxHash,
  signedRolesCalldata,
  transfer,
} from "./core";
import { type Quote, type SendKind } from "./fee";
import { connectHot, hotAvailable, hotBatch, hotCall, hotSend, hotSign } from "./hot";
import { passkeySign, passkeySignRaw } from "./sign";
import { type ChainState, type SafeAccount, hasPasskey, loadAccount, loadSigners, onChain, salt, wedgieSigners } from "./state";
import { type PQKey, type PQWedgie, pqWedgieAt } from "./pq/lean";
import { type PQMode, pqMode, pqModeOf, pqSigsNoted } from "../pq";
import { Wedgie, wedgieSupported } from "./wedgie";
import { type Waiting, openTx, readWaiting, shareTx, sigHex } from "./share";
import { bio } from "@/lib/passkey";
import { isLocal } from "../local";
import { startSending } from "./sending";

/** Thrown by a send this device signed but that needs more signers: it's shared (lib/safe/share.ts) and its page opens. */
export class Shared extends Error {
  w: Waiting;
  constructor(w: Waiting) {
    super("Signed. Opening the transaction…");
    this.name = "Shared";
    this.w = w;
  }
}

export type FeeToken = "usdc" | "eth";

/** Which coin pays the fee: the coin being moved when it's USDC or ETH, else USDC, else ETH. The first one that
 *  covers it (a speck of USDC doesn't count: 11-15, a swap said "not enough USDC" with $12 of ETH there).
 *  `spend` is how much of `moved` this transaction takes. None covers: the first choice, so the screen says which. */
export function pickFee(q: Quote | null | undefined, moved: FeeToken | null, have: { usdc: bigint; eth: bigint }, spend = 0n): FeeToken {
  const order: FeeToken[] = moved === "eth" ? ["eth", "usdc"] : ["usdc", "eth"];
  if (!q) return moved ?? (have.usdc > 0n ? "usdc" : "eth");
  const covers = (t: FeeToken) => have[t] >= (t === moved ? spend : 0n) + BigInt(t === "usdc" ? q.feeUsdc : q.feeEth);
  return order.find(covers) ?? order[0];
}
/** What a swap lands on `chainId` in a coin the fee can be paid in (USDC, the network's coin), at the least the route
 *  may give. The fee is the batch's last call, so it can come out of this: a wallet with neither coin can still swap
 *  to one. Nothing when the swap lands on another network. */
export function landsFee(r: { to: { chainId: number; address: Address }; toAmountMin: string } | null | undefined, chainId: number): { usdc: bigint; eth: bigint } {
  const none = { usdc: 0n, eth: 0n };
  if (!r || r.to.chainId !== chainId) return none;
  if (r.to.address === zeroAddress) return { usdc: 0n, eth: BigInt(r.toAmountMin) };
  const usdc = chainById(chainId)?.usdc;
  return usdc && eq(r.to.address, usdc) ? { usdc: BigInt(r.toAmountMin), eth: 0n } : none;
}
/** The coins the fee can be paid in on a network, as words: "USDC or xDAI". */
export function feeCoinNames(chainId: number): string {
  const c = chainById(chainId);
  const sym = c?.native.symbol ?? "ETH";
  return c?.usdc && sym !== "USDC" ? `USDC or ${sym}` : sym;
}
/** A signer is an owner's address. How it signs is worked out per address (`howSigns`): there are no kinds of owner. */
export type Signer = Address;
export type How = "faceid" | "wedgie" | "wallet" | "friend";
const eq = (x: Address, y: Address) => x.toLowerCase() === y.toLowerCase();

/** How this device gets `s`'s signature: this phone's passkey, the wedgie (a passkey signer that isn't this phone's),
 * a browser wallet (any other address: MetaMask, a Ledger, a paper seed loaded into a wallet), or not here at all:
 * someone else's passkey (a friend: they sign from the transaction's link). */
/** This passkey's signer on st's network: its own, or where the wallet was upgraded the both-keys one (state.ts onChain). */
const signerHere = (a: SafeAccount, st: Pick<ChainState, "chainId" | "pq">): Address => onChain(a, st.chainId, st).burnerSigner;

export function howSigns(a: SafeAccount, st: ChainState, s: Signer): How {
  if (eq(s, signerHere(a, st))) return "faceid";
  if (st.friends.some(f => eq(f, s))) return "friend";
  if (st.wedgieSlots.some(w => eq(w, s))) return "wedgie";
  return "wallet";
}
/** The signer this browser signs as by itself on this network: this phone's passkey, else the browser wallet
 * connected here (a Safe opened by its address). null: neither is a signer there. */
export function own(a: SafeAccount, st: ChainState): Signer | null {
  const is = (x?: Address) => !!x && st.owners.some(o => eq(o, x));
  return is(signerHere(a, st)) ? signerHere(a, st) : is(a.me) ? a.me! : null;
}
/** Can this browser sign for the wallet on screen? Its own wallet: yes. A Safe opened by its address: once one of
 * its signers is found here (a passkey, a connected browser wallet, a wedgie plugged in). */
export const canSign = (a: SafeAccount, states: ChainState[]) =>
  !a.watch ||
  states.some(
    st => st.deployed && (!!own(a, st) || (!!a.wedgie && st.wedgieSlots.some(s => wedgieSigners(a.wedgie!).some(w => eq(w, s)))) || (!!a.pqWedgie && st.owners.some(o => !!pqWedgieAt(a.pqWedgie!, o)))),
  );
/** The wedgie slots that are post-quantum wedgies' (they sign in PQ Safe Signer; the rest in Safe Signer). */
export const pqSlotsOf = (st: Pick<ChainState, "pqWedgies" | "wedgieSlots">): Address[] => st.wedgieSlots.filter(s => !!st.pqWedgies[s.toLowerCase()]);
const pqWedgieIn = (st: ChainState, sigs: Sig[]): PQWedgie | undefined => sigs.map(s => st.pqWedgies[s.signer.toLowerCase()]).find(Boolean);
export const usesWedgie = (a: SafeAccount, st: ChainState, signers: Signer[]) => signers.some(s => howSigns(a, st, s) === "wedgie");
/** The fee is for the signatures it's executed with: one that others finish (signers short of the threshold) may be
 * finished by the wedgie, whose second key verifies P-256 in Solidity (10-31: quoted for Face ID alone, then the
 * wedgie signed on its page: "fee too low"). */
const feeWedgie = (a: SafeAccount, st: ChainState, signers: Signer[]) =>
  usesWedgie(a, st, signers) || (signers.length < st.threshold && st.wedgieSlots.length > 0);

/** Who signs, in words: "Face ID + Wedgie", "Face ID + 0x…" (the full address: draw it with <Words>, never bare). */
export function signerLabel(a: SafeAccount, st: ChainState, signers: Signer[]): string {
  const out: string[] = [];
  for (const s of signers) {
    const h = howSigns(a, st, s);
    const name = h === "faceid" ? bio() : h === "wedgie" ? "Wedgie" : (loadSigners(a.address)[s.toLowerCase()]?.name ?? s);
    if (!out.includes(name)) out.push(name);
  }
  return out.join(" + ");
}
export type Stage = "quote" | "signing" | "signing-hot" | "signing-wedgie" | "sending" | "confirming";

/**
 * A copy on your own computer with no relay made (Settings → Your relay) and a browser wallet here: that wallet
 * executes and pays the gas, no fee (Austin 11-23: the default when you run it locally). Never on our site. A relay
 * you made stays the default: you chose it.
 */
let noRelay: { at: number; v: Promise<boolean> } | null = null;
export function selfFirst(chainId: number): Promise<boolean> {
  if (!isLocal() || !hotAvailable()) return Promise.resolve(false);
  if (!noRelay || Date.now() - noRelay.at > 5000)
    noRelay = {
      at: Date.now(),
      v: fetch(`/api/local/relay?chainId=${chainId}`, { cache: "no-store" })
        .then(r => r.json())
        .then(j => j?.address === null, () => false),
    };
  return noRelay.v;
}
// the relay sets a wallet up on a new network, and pays out a claim: those can't go without one
const needsRelay = (kind: SendKind) => kind.startsWith("first") || kind === "claim";

/** How many post-quantum signatures a send signed by `signers` is executed with: this passkey's where the wallet was
 * upgraded, a post-quantum wedgie's. Short of the threshold, the rest sign later: counted as post-quantum while such
 * signers are left (the fee is in the batch, so it must cover whoever finishes it). */
export function pqSigs(a: SafeAccount, st: ChainState, signers: Signer[]): number {
  const isPQ = (s: Signer) => (!!st.pq && eq(s, signerHere(a, st))) || !!st.pqWedgies[s.toLowerCase()];
  const here = signers.filter(isPQ).length;
  const rest = st.owners.filter(o => !signers.some(s => eq(s, o)) && isPQ(o)).length;
  return here + Math.min(Math.max(st.threshold - signers.length, 0), rest);
}
/** What the relay is told about a send's post-quantum keys (lib/pq.ts PQMode). `up`: a key's contracts go out too. */
const pqModeFor = (o: Pick<OwnersOpts, "account" | "state" | "signers" | "pq" | "pqWedgie">): PQMode => pqMode(pqModeOf(pqSigs(o.account, o.state, o.signers), !!o.pq || !!o.pqWedgie));

/** `pq`: what the send has to do with post-quantum keys (lib/pq.ts PQMode). Left out, the open wallet decides: what
 * its sends carry on this network, as last read (state.ts readChain). */
export async function getQuote(chainId: number, kind: SendKind, extraGas?: bigint, pq?: PQMode): Promise<Quote> {
  if (!needsRelay(kind) && (await selfFirst(chainId))) return selfQuote(chainId, kind);
  const me = kind === "claim" ? null : loadAccount();
  const mode = pq ?? pqMode(pqModeOf(pqSigsNoted(chainId, me?.address) ?? (me?.pqOn?.includes(chainId) ? 1 : 0)));
  const { ok, j } = await relayJson(chainId, `/api/safe/relay?chainId=${chainId}&kind=${kind}${extraGas ? `&extra=${extraGas}` : ""}${mode ? `&pq=${mode}` : ""}`);
  if (!ok) throw new Error(j.error || "no quote");
  return j;
}

/** The relay's own small daily USDC allowance, so its fee doesn't come off the daily limit. None when no relay takes a fee. */
export async function feeApartCalls(chainId: number, safe: Address, usdc: Address, perDay: bigint, now: bigint): Promise<Call[]> {
  const q = await getQuote(chainId, "setup");
  return q.self ? [] : feeAllowanceCalls(safe, usdc, q.relayer, perDay, now);
}
/** The fee as calls to add to a batch: none when no relay takes one (a `self` quote). */
export const feeCalls = (q: Quote, token: FeeToken): Call[] => (q.self ? [] : [feeCall(q, token)]);
export function feeCall(q: Quote, token: FeeToken): Call {
  const usdc = chainById(q.chainId)?.usdc;
  if (token === "usdc" && usdc) return transfer(usdc, q.relayer, BigInt(q.feeUsdc));
  return transfer(zeroAddress, q.relayer, BigInt(q.feeEth));
}

async function post(body: { chainId: number; [k: string]: unknown }): Promise<Hash> {
  const { ok, status, j } = await relayJson(body.chainId, "/api/safe/relay", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
  });
  if (!ok) throw new Error(j.error === "fee too low" ? "Gas went up while you signed. Try again." : j.error || `relay: ${status}`);
  return j.hash;
}

export async function waitFor(chainId: number, hash: Hash) {
  const rc = await publicClient(chainId).waitForTransactionReceipt({ hash, timeout: 180_000, pollingInterval: 1500 });
  if (rc.status !== "success") throw new Error("It failed on the network. Nothing moved.");
  // it may have set this wallet's ENS name (the ENS app): useName re-reads the wallet's own name, past every cache
  try {
    const me = loadAccount()?.address;
    if (me) window.dispatchEvent(new CustomEvent("iws:landed", { detail: me }));
  } catch {}
  return rc;
}

/**
 * An owner transaction: `calls` + the relay's fee as one batch, signed by `signers` (enough for the threshold),
 * relayed. Deploys the Safe first on a chain where it isn't yet (the burner's key is in the account).
 */
type OwnersOpts = {
  account: SafeAccount;
  state: ChainState;
  calls: Call[];
  signers: Signer[];
  feeToken: FeeToken;
  wedgie?: Wedgie | null;
  setup?: boolean; // a level change: bigger gas budget
  swapGas?: bigint; // a swap: its route's own gas, on top of the Safe tx
  lands?: { usdc: bigint; eth: bigint }; // a swap: what it lands here that the fee can come out of (landsFee)
  dappGas?: bigint; // a site's calls (WalletConnect): their own gas, on top of the Safe tx
  quote?: Quote; // the one the user saw, if still fresh and for the same kind of send
  label?: string; // what it does, in words: shown on the computer that finishes it with the wedgie
  pq?: PQKey; // the upgrade to this post-quantum key (pq/upgrade.ts): the relay puts its contracts out, bigger budget
  pqWedgie?: PQWedgie; // this post-quantum wedgie becomes a signer: the relay puts its contracts out
  self?: boolean; // your own browser wallet sends it and pays the gas: no relay, no fee
  nonce?: bigint; // this number, not the next free one (Reject: takes a waiting tx's number so it can never run)
  onStage?: (s: Stage, hash?: Hash) => void;
};
export type Prepared = { opts: OwnersOpts; t: SafeTx; h: Hex; fee: Quote };

/**
 * Everything before the first signature (quote, nonce, hash). Kept apart so the signing can start straight from a
 * tap: Safari only allows Face ID inside a user gesture, and network calls first can use that gesture up.
 */
export async function prepareOwners(opts: OwnersOpts): Promise<Prepared> {
  const { account: a, state: st, signers } = opts;
  const chainId = st.chainId;
  // a Safe opened by its address is only where it was deployed: we can't set one up that we didn't make
  if (a.watch && !st.deployed) throw new Error(`This wallet isn't on ${chainById(chainId)?.name ?? "this network"}.`);
  const signerCode = signers.some(s => eq(s, signerHere(a, st))) ? await codeOnce(chainId, signerHere(a, st)).catch(() => undefined) : "0x01";
  const fresh = !st.deployed || !signerCode || signerCode === "0x"; // the relay deploys the Safe and/or the burner's signer too
  const kind = ownersKind(fresh, feeWedgie(a, st, signers), opts);
  if (!opts.self && !fresh && (await selfFirst(chainId))) opts = { ...opts, self: true };
  if (opts.self) {
    // anyone can send a signed Safe transaction; the relay only adds deploying the wallet on a new network
    if (fresh) throw new Error("Execute one with the fee first on this network. That sets the wallet up there.");
    if (!hotAvailable()) throw new Error("No browser wallet here to execute it.");
    const t: SafeTx = batch(opts.calls, opts.nonce ?? (await freshNonce(chainId, a.address, st)));
    return { opts, t, h: safeTxHash(chainId, a.address, t), fee: selfQuote(chainId, kind) };
  }
  const have = feeCoins(chainId, a.address);
  // the quote on screen stands only if it was priced for the same post-quantum signatures (two cost twice one's gas)
  const mode = pqModeFor(opts);
  const q = opts.quote && opts.quote.kind === kind && (opts.quote.pq ?? "") === mode && opts.quote.until > Date.now() + 30_000 ? opts.quote : await getQuote(chainId, kind, opts.swapGas ?? opts.dappGas, mode);
  const h = await have;
  // neither coin covers the fee: say so now, not as a failed send (Austin 11-16: "any time the wallet detects that
  // we don't have gas, show that clearly")
  if (h && h.usdc + (opts.lands?.usdc ?? 0n) < BigInt(q.feeUsdc) && h.eth + (opts.lands?.eth ?? 0n) < BigInt(q.feeEth)) throw new Error(noFeeText(chainId, q));
  const t: SafeTx = batch([...opts.calls, feeCall(q, opts.feeToken)], opts.nonce ?? (await freshNonce(chainId, a.address, st)));
  return { opts, t, h: safeTxHash(chainId, a.address, t), fee: q };
}

/** The wallet's USDC and native coin on this network, or null when they can't be read (then nothing is said). */
async function feeCoins(chainId: number, safe: Address): Promise<{ usdc: bigint; eth: bigint } | null> {
  const pc = publicClient(chainId);
  const usdc = chainById(chainId)?.usdc;
  try {
    const [u, e] = await Promise.all([
      usdc ? (pc.readContract({ address: usdc, abi: abi.erc20, functionName: "balanceOf", args: [safe] }) as Promise<bigint>) : 0n,
      pc.getBalance({ address: safe }),
    ]);
    return { usdc: u, eth: e };
  } catch {
    return null;
  }
}

/** The one way to say this wallet can't pay its fee. It pays in USDC or the network's coin, either one (a browser
 * wallet pays its own gas in the coin only: hot.ts says that). */
export function noFeeText(chainId: number, q?: Quote): string {
  const c = chainById(chainId);
  const sym = c?.native.symbol ?? "ETH", net = c?.name ?? "this network";
  return `Not enough ${c?.usdc ? `USDC or ${sym}` : sym} on ${net} for the fee.`;
}

/** The fee has moved enough to show (5% either way), or the quote on screen is about to run out. Under that the
 * old one stands: the relay takes it (the fee has a 1.5x margin), and the screen doesn't change every block. */
export function feeMoved(old: Quote, q: Quote): boolean {
  const a = BigInt(old.feeEth);
  const b = BigInt(q.feeEth);
  return old.until < Date.now() + 60_000 || (a > b ? a - b : b - a) * 20n > a;
}

/** A prepared tx with the fee as gas is now: the same calls, the same number (no nonce or queue read, so it can run
 * every few seconds while a sheet is up: EXPECTATIONS #6). The same object back when the fee hasn't moved. For calls
 * that don't depend on the fee (a site's); Send everything builds its own (what it sends is the balance less the fee). */
export async function requote(p: Prepared): Promise<Prepared> {
  if (p.opts.self) return p;
  const chainId = p.opts.state.chainId;
  const q = await getQuote(chainId, p.fee.kind, p.opts.swapGas ?? p.opts.dappGas, pqModeFor(p.opts));
  if (!feeMoved(p.fee, q)) return p;
  const t: SafeTx = batch([...p.opts.calls, feeCall(q, p.opts.feeToken)], p.t.nonce);
  return { opts: p.opts, t, h: safeTxHash(chainId, p.opts.account.address, t), fee: q };
}

/**
 * A tx that goes to the queue (the keys signing here can't reach the threshold): on Home now, before anything is
 * signed, kept in this browser with no signature. Any key signs it on its page: Face ID, the wedgie, MetaMask or
 * Rainbow (Austin 11-12: the sheet only offered Face ID, MetaMask couldn't sign there, and closing it left nothing
 * on Home to sign). Synchronous up to the save, so Face ID can still start straight from the tap after it.
 * null: it doesn't go to the queue (enough keys here, or the wallet isn't on this network yet).
 */
export function keepUnsigned(p: Prepared): Waiting | null {
  const { account: a, state: st, signers } = p.opts;
  if (p.opts.self || !st.deployed) return null;
  const here = signers.filter(s => {
    const h = howSigns(a, st, s);
    return h === "faceid" || h === "wallet" || (h === "wedgie" && (!!p.opts.wedgie || wedgieSupported()));
  });
  if (here.length >= st.threshold) return null;
  const w: Waiting = { chainId: st.chainId, safe: a.address, tx: p.t, hash: p.h, sigs: [], label: p.opts.label };
  shareTx(w).catch(() => {});
  queued.set(`${st.chainId}:${a.address}`, p.t.nonce);
  return w;
}

/** Sign (the burner first, straight from the tap) and relay. */
export async function finishOwners(p: Prepared): Promise<Hash> {
  const { account: a, state: st, signers } = p.opts;
  const { t, h } = p;
  const chainId = st.chainId;
  const stage = p.opts.onStage ?? (() => {});
  // a fee quoted too long ago (a sheet left open): the relay would refuse it after you signed. Say so first.
  if (!p.opts.self && p.fee.until < Date.now()) throw new Error("The fee is out of date. Try again.");
  const face = signers.some(s => howSigns(a, st, s) === "faceid");
  const wallets = signers.filter(s => howSigns(a, st, s) === "wallet");
  const slots = signers.filter(s => howSigns(a, st, s) === "wedgie");
  // everything that can fail without a signature fails first: never ask the wedgie to sign for a key that isn't here
  if (wallets.length && !hotAvailable()) throw new Error("No browser wallet here to sign. Pick another way to sign.");
  // without Face ID first (whose prompt must start straight from the tap), check the browser wallet is the right one
  // before the wedgie is asked to press anything
  if (wallets.length && !face) {
    await connectHot([wallets[0]]);
  }
  // the wedgie can't plug in here (a phone): sign the rest; it goes in the queue and the wedgie signs on its page
  const later = slots.length > 0 && !p.opts.wedgie && !wedgieSupported();
  // going to the queue: on Home before the first signature, so a cancelled Face ID still leaves it there to sign
  keepUnsigned(p);
  const sigs: Sig[] = [];
  let ownWedgie: Wedgie | null = null;
  try {
    if (face) {
      stage("signing");
      sigs.push(await passkeySign(a.credentialId, signerHere(a, st), h, chainId));
    }
    for (const w of wallets) {
      stage("signing-hot");
      sigs.push(await hotSign(chainId, a.address, t, w));
    }
    if (slots.length && !later) {
      const w = p.opts.wedgie ?? (ownWedgie = await Wedgie.connect());
      stage("signing-wedgie");
      sigs.push(...(await w.sign(chainId, a.address, t, h, slots, pqSlotsOf(st))));
    }
  } finally {
    await ownWedgie?.close();
  }
  // not enough signatures for the Safe yet: the others sign from a link (the tx page)
  if (sigs.length < st.threshold) {
    if (!st.deployed) throw new Error("Set the wallet up on this network first.");
    stage("sending");
    const w: Waiting = { chainId, safe: a.address, tx: t, hash: h, sigs: sigs.map(s => ({ owner: s.signer, signature: sigHex(s) })), label: p.opts.label };
    // not waited for (Austin 11-12: its page and Home's card come up at once). It's in this browser and on Home
    // before the first network call; Safe's service and our queue take it behind the page (up to 15 s each)
    shareTx(w).catch(() => {});
    queued.set(`${chainId}:${a.address}`, t.nonce);
    // one thing here: your signature. The rest (the wedgie, or a link for the others) happens on its page. Callers
    // treat Shared as done (no error, nothing left ready to sign): the sheet is already the transaction's.
    openTx(w);
    throw new Shared(w);
  }
  stage("sending");
  const signatures = encodeSignatures(sigs);
  // on Activity's top until it lands, even if the sheet is pulled down now
  const out = startSending(chainId, a.address, p.opts.calls);
  try {
    const hash = p.opts.self
      ? await hotSend(chainId, a.address, execData(t, signatures))
      : // no passkey here (a wallet opened to watch, signed by its wedgie): no burner key to send
        await post({ chainId, kind: "exec", safe: a.address, tx: t, signatures, ...(hasPasskey(a) ? { burner: { x: a.qx, y: a.qy, pq: p.opts.pq ?? st.pq } } : {}), wedgie: slots.length > 0,
          // a post-quantum wedgie being added, or signing: the relay makes sure its contracts are there
          ...(p.opts.pqWedgie ?? pqWedgieIn(st, sigs) ? { pqWedgie: p.opts.pqWedgie ?? pqWedgieIn(st, sigs) } : {}) });
    out.hash(hash);
    stage("confirming", hash);
    await waitFor(chainId, hash);
    used.set(`${chainId}:${a.address}`, t.nonce);
    return hash;
  } finally {
    out.done();
  }
}

/**
 * A wallet opened to watch (?watch=) that isn't a Safe on this network: a plain address. No key of ours can sign
 * for it; the browser wallet that holds that address can (Austin 11-15: "a lot of times I'll be watching a wallet
 * that I have as a browser wallet").
 */
export const asItself = (a: SafeAccount, st?: ChainState) => !hasPasskey(a) && !!st && !st.deployed;

/** Thrown by `itselfSend`'s `check`: what was agreed went out of date between two of its transactions. */
export class Stale extends Error {}

/**
 * The calls as plain transactions from the address itself, one after another, each waited for: its own browser
 * wallet sends them and pays the gas. No Safe, no relay, no fee. Not one transaction, so (review 11-15):
 *   - an approval already in place isn't asked for again (a second try after the first stopped half way), and an
 *     approval back to 0 is skipped when nothing is left to take back (a swap spends all it approved);
 *   - `check` runs before every call that isn't an approval: a swap's price may have run out while the approval
 *     landed. It throws (Stale) to stop there;
 *   - once the real call is in, a reset that is refused or fails doesn't undo it: the hash still comes back.
 * The hash back is the last call that isn't a reset (a swap's own, which the bridge is followed by).
 */
export async function itselfSend(opts: { account: SafeAccount; state: ChainState; calls: Call[]; check?: () => void; onStage?: (s: Stage, hash?: Hash) => void }): Promise<Hash> {
  const { account: a, state: st, calls } = opts;
  const chainId = st.chainId;
  const stage = opts.onStage ?? (() => {});
  const isApprove = (c: Call) => c.value === 0n && c.data.length === 138 && c.data.startsWith("0x095ea7b3");
  const out = startSending(chainId, a.address, calls);
  let main: Hash | undefined;
  try {
    // one popup, all or nothing, where the wallet can (hotBatch)
    if (calls.length > 1) {
      opts.check?.();
      stage("signing-hot");
      const one = await hotBatch(chainId, a.address, calls);
      if (one) {
        out.hash(one);
        stage("confirming", one);
        await waitFor(chainId, one);
        return one;
      }
    }
    for (const c of calls) {
      const approve = isApprove(c);
      const want = approve ? BigInt("0x" + c.data.slice(74)) : 0n;
      const back = approve && want === 0n;
      if (approve) {
        const spender = ("0x" + c.data.slice(34, 74)) as Address;
        const has = await publicClient(chainId).readContract({ address: c.to, abi: abi.erc20, functionName: "allowance", args: [a.address, spender] }).catch(() => null);
        if (has !== null && (back ? has === 0n : has >= want)) continue;
      } else opts.check?.();
      try {
        stage("signing-hot");
        const hash = await hotCall(chainId, a.address, c);
        if (!back || !main) {
          main = hash;
          out.hash(hash);
        }
        stage("confirming", main);
        await waitFor(chainId, hash);
      } catch (e) {
        if (back && main) continue; // the real call is in: a reset that didn't happen is a leftover approval, not a failure
        throw e;
      }
    }
    if (!main) throw new Error("Nothing to execute.");
    return main;
  } finally {
    out.done();
  }
}

/** No relay, no fee: a quote of zero, so the UI can keep reading `fee`. */
const selfQuote = (chainId: number, kind: SendKind): Quote =>
  ({ chainId, relayer: zeroAddress, kind, gasPrice: "0", ethUsd: 0, feeEth: "0", feeUsdc: "0", until: Date.now() + 5 * 60_000, self: true });

/**
 * An owner transaction: `calls` + the relay's fee as one batch, signed by `signers` (enough for the threshold),
 * relayed. Deploys the Safe first on a chain where it isn't yet (the burner's key is in the account).
 */
export async function ownersSend(opts: OwnersOpts): Promise<Hash> {
  (opts.onStage ?? (() => {}))("quote");
  return finishOwners(await prepareOwners(opts));
}

function ownersKind(fresh: boolean, wedgie: boolean, o: { setup?: boolean; swapGas?: bigint; dappGas?: bigint }): SendKind {
  if (o.setup) return fresh ? "first-setup" : "setup";
  if (o.dappGas !== undefined) return fresh ? "first-dapp" : wedgie ? "dapp-wedgie" : "dapp";
  if (o.swapGas !== undefined) return fresh ? "first-swap" : wedgie ? "swap-wedgie" : "swap";
  return fresh ? "first" : wedgie ? "exec-wedgie" : "exec";
}

/** The kind of relayed send (and so the fee quote) a send will be. */
export async function sendKind(
  a: SafeAccount,
  st: ChainState,
  path: "owners" | "budget",
  signers: Signer[],
  o: { swapGas?: bigint; dappGas?: bigint } = {},
): Promise<SendKind> {
  if (path === "budget") return "roles";
  const code = signers.some(s => eq(s, signerHere(a, st))) ? await codeOnce(st.chainId, signerHere(a, st)).catch(() => undefined) : "0x01";
  return ownersKind(!st.deployed || !code || code === "0x", feeWedgie(a, st, signers), o);
}

/** RPC nodes lag a block now and then: never reuse a nonce this page just used. A wallet that needs 2+ signatures
 * goes after what's waiting (as Safe{Wallet} does): two waiting with one number, sending one kills the other. */
const used = new Map<string, bigint>();
// one queued from this page: held only while the queue still has it (or can't be read). A removed one frees its
// number (review 10-31: queue 10, remove it, the next got 11 and could never run)
const queued = new Map<string, bigint>();
/** A number a signed transaction took without the relay (a CoW order's approval, run by the solver). */
export const nonceUsed = (chainId: number, safe: Address, nonce: bigint) => void used.set(`${chainId}:${safe}`, nonce);
export async function freshNonce(chainId: number, safe: Address, st: ChainState): Promise<bigint> {
  let n = st.nonce;
  if (st.deployed) n = await publicClient(chainId).readContract({ address: safe, abi: abi.safe, functionName: "nonce" }).catch(() => st.nonce);
  const base = n;
  const waiting = st.deployed && st.threshold > 1 ? await readWaiting(chainId, safe, n).catch(() => null) : [];
  for (const w of waiting ?? []) if (w.tx.nonce >= n) n = w.tx.nonce + 1n;
  const q = queued.get(`${chainId}:${safe}`);
  if (q !== undefined && q >= base && q >= n && (waiting === null || waiting.some(w => w.tx.nonce === q))) n = q + 1n;
  const last = used.get(`${chainId}:${safe}`);
  return last !== undefined && last >= n ? last + 1n : n;
}

/** The burner alone, within its daily budget (levels 2+): a signed Roles call, relayed. One Face ID. */
export async function budgetSend(opts: {
  account: SafeAccount;
  state: ChainState;
  calls: Call[]; // all ETH, or all USDC transfers
  feeToken: FeeToken;
  quote?: Quote;
  self?: boolean; // your own browser wallet sends it and pays the gas: no relay, no fee
  onStage?: (s: Stage, hash?: Hash) => void;
}): Promise<Hash> {
  const { account: a, state: st } = opts;
  const stage = opts.onStage ?? (() => {});
  stage("quote");
  if (!opts.self && st.deployed && (await selfFirst(st.chainId))) opts = { ...opts, self: true };
  if (opts.self && !st.deployed) throw new Error("Execute one with the fee first on this network. That sets the wallet up there.");
  if (opts.self && !hotAvailable()) throw new Error("No browser wallet here to execute it.");
  const q = opts.self ? null : opts.quote && opts.quote.kind === "roles" && opts.quote.until > Date.now() + 30_000 ? opts.quote : await getQuote(st.chainId, "roles");
  const call = rolesSpendCall(q ? [...opts.calls, feeCall(q, opts.feeToken)] : opts.calls);
  const s: Hex = salt();
  const h = moduleTxHash(st.chainId, rolesAddress(a.address), call, s);
  stage("signing");
  const signature = await passkeySignRaw(a.credentialId, signerHere(a, st), h, st.chainId);
  stage("sending");
  const out = startSending(st.chainId, a.address, opts.calls);
  try {
    const hash = opts.self
      ? await hotSend(st.chainId, rolesAddress(a.address), signedRolesCalldata(call, signerHere(a, st), signature, s))
      : await post({ chainId: st.chainId, kind: "roles", safe: a.address, call, signer: signerHere(a, st), signature, salt: s });
    out.hash(hash);
    stage("confirming", hash);
    await waitFor(st.chainId, hash);
    return hash;
  } finally {
    out.done();
  }
}

/**
 * One way to reach the threshold: which owners sign, and whether this device can get their signatures.
 * `of` = how many owners the wallet has.
 */
export type SignerOption = { signers: Signer[]; label: string; threshold: number; of: number; ready: boolean; why?: string; later?: string; share?: boolean };

/**
 * Every set of owners that can sign an owners transaction on this chain, read from the owners and threshold on chain.
 * Owners are grouped by what signs for them (one wedgie press signs all its slots; each browser-wallet address is its
 * own). Minimal sets only (no group that isn't needed), the ones this device can sign first.
 */
export function signerOptions(st: ChainState, a: SafeAccount): SignerOption[] {
  const t = st.threshold;
  const groups: Signer[][] = [];
  if (st.owners.some(o => eq(o, signerHere(a, st))) || !st.deployed) groups.push([signerHere(a, st)]);
  // one press signs every slot of a wedgie in Safe Signer; a post-quantum wedgie is its own one slot, another app
  const plain = st.wedgieSlots.filter(s => !st.pqWedgies[s.toLowerCase()]);
  if (plain.length) groups.push(plain);
  for (const w of pqSlotsOf(st)) groups.push([w]);
  for (const w of st.wallets) groups.push([w]);
  const out: SignerOption[] = [];
  for (let m = 1; m < 1 << groups.length && groups.length <= 12; m++) {
    const gs = groups.filter((_, i) => m & (1 << i));
    const n = gs.reduce((k, g) => k + g.length, 0);
    if (n < t || gs.some(g => n - g.length >= t)) continue;
    const signers = gs.flat();
    const wallets = signers.filter(s => howSigns(a, st, s) === "wallet");
    const why = wallets.length > 1 ? "two browser wallets can't sign together here yet" : wallets.length && !hotAvailable() ? "needs a browser wallet here" : undefined;
    // the wedgie on a phone: sign here, finish on the computer (a send parks for it)
    const later = usesWedgie(a, st, signers) && !wedgieSupported() ? "the wedgie signs after, on its page" : undefined;
    out.push({ signers, label: signerLabel(a, st, signers), threshold: t, of: st.owners.length, ready: !why, why, later });
  }
  // always one more way: sign here, and the other signers sign from a link (wallets with other people on them)
  const mine = own(a, st);
  if (t > 1 && st.deployed && mine)
    out.push({ signers: [mine], label: `${signerLabel(a, st, [mine])}, then share`, threshold: t, of: st.owners.length, ready: true, later: "the others sign from a link", share: true });
  const face = (o: SignerOption) => Number(o.signers.some(s => eq(s, signerHere(a, st))));
  return out.sort(
    (x, y) =>
      Number(y.ready) - Number(x.ready) || Number(!!x.share) - Number(!!y.share) || Number(!!x.later) - Number(!!y.later) || x.signers.length - y.signers.length || face(y) - face(x),
  );
}

/** A wallet that needs 2+ signatures: this browser's signer signs (Face ID, or its browser wallet), then the transaction's page (wedgie, or share). */
export const signThenQueue = (st: ChainState, a: SafeAccount) => st.threshold > 1 && st.deployed && !!own(a, st);

/** Under "Signed by", when this browser's signer signs and the rest sign after (signThenQueue). */
export const queueNote = (st: ChainState, a: SafeAccount) => (!signThenQueue(st, a) ? undefined : st.wedgieSlots.length ? "then the wedgie or the others" : "then the others");

/** The keys to ask for by default: Face ID then the queue; or, `inline` (a site waiting for the answer), the first
 * option this device can sign. */
export function ownerSigners(st: ChainState, a: SafeAccount, inline = false): Signer[] {
  const mine = own(a, st);
  if (!inline && signThenQueue(st, a)) return [mine!];
  if (st.threshold <= 1 && (!st.deployed || mine)) return [mine ?? signerHere(a, st)];
  return signerOptions(st, a)[0]?.signers ?? [signerHere(a, st)];
}

/** Which keys a send needs, given the wallet's shape on that chain and what's within the burner's budget. */
export function plan(st: ChainState, a: SafeAccount, token: Address, amount: bigint, fee: bigint, feeIsSameToken: boolean) {
  if (st.threshold === 1) return { path: "owners" as const, signers: ownerSigners(st, a) };
  const usdc = chainById(st.chainId)?.usdc?.toLowerCase();
  const isEth = token === zeroAddress;
  const isUsdc = token.toLowerCase() === usdc;
  if (st.budget && (isEth || isUsdc)) {
    const left = isEth ? st.budget.eth : st.budget.usdc;
    // a USDC fee on its own allowance doesn't come off the limit: the full limit can be sent
    const feeApart = isUsdc && feeIsSameToken && st.budget.feeUsdc !== null && fee <= st.budget.feeUsdc;
    if (amount + (feeIsSameToken && !feeApart ? fee : 0n) <= left) return { path: "budget" as const, signers: [signerHere(a, st)] };
  }
  // a big move: enough owners for the threshold
  return { path: "owners" as const, signers: ownerSigners(st, a) };
}
