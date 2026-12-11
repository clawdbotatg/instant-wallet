import { type Address, type Hex, getAddress, isHex, keccak256, size, toBytes, toHex, zeroAddress } from "viem";
import { ALLOWANCE_MODULE, COMPOSABLE_COW, EXT_HANDLER, cowDomain, repeatAbi } from "./repeat";
import { CHAINS, codeOnce, publicClient } from "../chains";
import { DAO, KEY_ETH, KEY_FEE_USDC, KEY_USDC, MULTICALL3, RECOVERY_14D, RECOVERY_60D, RECOVERY_7D, RECOVERY_DAYS, RECOVERY_MODULES } from "./config";
import { abi, rolesAddress, safeAddress, signerAddress } from "./core";
import { VERIFIERS_SLOT2 } from "./config";
import { type PQKey, type PQWedgie, LEAN_CODES, bothAbi, leanKeyAbi, onVer, pqKeyOf, pqSignerAddress, pqWedgieAt, verOf } from "./pq/lean";
import { isPQ, notePQSigs } from "../pq";

/** This device's wallet: the burner passkey, and what it learned about the other keys. Stored in localStorage. */
export type SafeAccount = {
  credentialId: string;
  qx: Hex;
  qy: Hex;
  burnerSigner: Address;
  address: Address;
  pq?: PQKey; // this passkey's leanSPHINCS key, once the wallet was upgraded somewhere (lib/safe/pq/lean.ts)
  pqOn?: number[]; // the networks where the wallet's owner is the both-keys signer, as last read (readChain)
  hot?: Address; // MetaMask etc., once added
  wedgie?: { x: Hex; y: Hex }; // the wedgie's key, once paired
  pqWedgie?: PQWedgie; // a post-quantum wedgie's two keys, once paired (PQ Safe Signer; lib/safe/pq/lean.ts)
  paper?: Address; // the paper seed's address, once it's the recovery address
  recovered?: boolean; // a new phone taking over an existing wallet: `address` is that wallet, not this key's own
  watch?: boolean; // a Safe opened by its address (/0x…, /name.eth), not this browser's own wallet: never saved
  me?: Address; // the signer a browser wallet here holds (found connected, or after Connect)
};

/** credentialId of an account with no passkey here: a Safe opened by its address. */
export const WATCH = "watch";
export const hasPasskey = (a: SafeAccount) => a.credentialId !== WATCH;
/** Any Safe by its address. It signs with whatever this browser turns out to hold (lib/safe/send.ts `own`). */
export const watchAccount = (address: Address): SafeAccount => ({ credentialId: WATCH, qx: "0x", qy: "0x", burnerSigner: zeroAddress, address: getAddress(address), watch: true });
/** A Safe opened by its address that one of this browser's passkeys is a signer on: that passkey signs for it. */
export const watchWith = (k: SafeAccount, address: Address): SafeAccount => ({ ...accountFor(k.credentialId, k.qx, k.qy, address, k.pq, k.pqOn), wedgie: k.wedgie, pqWedgie: k.pqWedgie, watch: true });

/** `burnerSigner` is the passkey's own signer: the wallet's first owner, and what its address is worked out from. On a
 * network where the wallet was upgraded the owner is another contract: every network's code asks onChain(). */
export function accountFor(credentialId: string, qx: Hex, qy: Hex, recovering?: Address, pq?: PQKey, pqOn?: number[]): SafeAccount {
  const burnerSigner = signerAddress(qx, qy);
  const key = pq ? { pq, ...(pqOn?.length ? { pqOn } : {}) } : {};
  if (recovering) return { credentialId, qx, qy, burnerSigner, address: getAddress(recovering), recovered: true, ...key };
  return { credentialId, qx, qy, burnerSigner, address: safeAddress(burnerSigner), ...key };
}

/** The account as one network sees it: where the wallet was upgraded, `burnerSigner` is the both-keys signer (the
 * passkey AND its leanSPHINCS key). `st.pq` (this network, just read) wins over what the account remembers. */
export function onChain(a: SafeAccount, chainId: number, st?: Pick<ChainState, "pq"> | null): SafeAccount {
  const pq = st ? st.pq : a.pq && a.pqOn?.includes(chainId) ? a.pq : undefined;
  if (!pq || !hasPasskey(a)) return a;
  return { ...a, pq, burnerSigner: pqSignerAddress(a.qx, a.qy, pq) };
}
/** The account as it is kept: `burnerSigner` its passkey's own signer, whatever a network's copy (onChain) said. */
export const plainAccount = (a: SafeAccount): SafeAccount => (hasPasskey(a) ? { ...a, burnerSigner: signerAddress(a.qx, a.qy) } : a);
/** What the networks said about the post-quantum key, kept on the account (null: nothing new). */
export function withPQ(a: SafeAccount, states: ChainState[]): SafeAccount | null {
  if (!hasPasskey(a) || a.watch) return null;
  const on = states.filter(s => s.pq).map(s => s.chainId);
  const read = new Set(states.map(s => s.chainId));
  const pqOn = [...(a.pqOn ?? []).filter(c => !read.has(c)), ...on].sort((x, y) => x - y);
  const pq = states.find(s => s.pq)?.pq ?? a.pq;
  if (JSON.stringify(pqOn) === JSON.stringify(a.pqOn ?? []) && pq?.root === a.pq?.root && pq?.seed === a.pq?.seed && (pq ? verOf(pq) : 0) === (a.pq ? verOf(a.pq) : 0)) return null;
  return { ...a, ...(pq ? { pq } : {}), pqOn };
}

export function wedgieSigners(w: { x: Hex; y: Hex }): [Address, Address] {
  return [signerAddress(w.x, w.y), signerAddress(w.x, w.y, VERIFIERS_SLOT2)];
}

// Safe's guard storage slot (GuardManager): keccak256("guard_manager.guard.address")
const GUARD_SLOT = keccak256(toHex("guard_manager.guard.address"));
const HANDLER_SLOT = keccak256(toHex("fallback_manager.handler.address"));

/** The address the wedgie's Safe signer shows on its home screen (precompile only, no fallback: wedgie-safe
 * safe_addr.py): not an owner here, but the blockie the person knows their wedgie by. */
export const wedgieHome = (w: { x: Hex; y: Hex }): Address => signerAddress(w.x, w.y, 0x100n << 160n);
/** The address to SHOW for an owner: a wedgie slot shows as the address on that wedgie's own screen (its blockie
 * must match the device), never its signer contract. Everything that draws an owner goes through this. */
/** The address to SHOW for someone's passkey: the Instant Wallet it makes, the one they know (its blockie, its name),
 * never its signer contract alone (Austin 11-12). Worked out from the key, never taken from what they send. */
export const passkeyHome = (k: { x: Hex; y: Hex }): Address => safeAddress(signerAddress(k.x, k.y));
// signer contract → the Instant Wallet its key makes, for every invited signer this browser has seen the key of.
// A fact worked out from the key, so it is safe to keep: <Who> reads it and draws the wallet wherever the signer turns up.
const HOMES = "iws.homes";
export function homeOf(signer: string): Address | null {
  try {
    return JSON.parse(localStorage.getItem(HOMES) || "{}")[signer.toLowerCase()] ?? null;
  } catch {
    return null;
  }
}
/** Remember an invited signer's wallet (from its key). Returns the signer contract's address. */
export function rememberHome(k: { x: Hex; y: Hex }): Address {
  const signer = signerAddress(k.x, k.y);
  try {
    const m = JSON.parse(localStorage.getItem(HOMES) || "{}");
    if (!m[signer.toLowerCase()]) localStorage.setItem(HOMES, JSON.stringify({ ...m, [signer.toLowerCase()]: passkeyHome(k) }));
  } catch {}
  return signer;
}
export const shownAs = (owner: Address, st: Pick<ChainState, "wedgieHomes">): Address => st.wedgieHomes[owner.toLowerCase()] ?? owner;

const KEY = "iws.account";
/** An account from storage. Addresses are recomputed, never trusted (except a recovered wallet's, which no key
 * derives). A post-quantum key that isn't a leanSPHINCS one (the site's before 12-09) is dropped, not kept beside
 * the new account: signing found it and failed with "not a leanSPHINCS key" (Austin, 12-09). */
function reread({ pq, pqOn, ...a }: SafeAccount): SafeAccount {
  return { ...a, ...accountFor(a.credentialId, a.qx, a.qy, a.recovered ? a.address : undefined, pqKeyOf(pq), pqOn) };
}
export function loadAccount(): SafeAccount | null {
  try {
    const v = localStorage.getItem(KEY);
    if (!v) return null;
    return reread(JSON.parse(v) as SafeAccount);
  } catch {
    return null;
  }
}
export function saveAccount(a: SafeAccount | null) {
  if (a) a = plainAccount(a);
  try {
    if (a) localStorage.setItem(KEY, JSON.stringify(a));
    else localStorage.removeItem(KEY);
  } catch {}
  if (a) saveKnown([a, ...knownAccounts().filter(k => !sameAccount(k, a))]);
}

/** Every wallet this browser has opened (Switch account lists them; the open one is checked). Public keys and
 * addresses only: opening one still takes its passkey to sign. */
const KNOWN = "iws.accounts";
const sameAccount = (a: SafeAccount, b: SafeAccount) => a.credentialId === b.credentialId && a.address.toLowerCase() === b.address.toLowerCase();
export function knownAccounts(): SafeAccount[] {
  let list: SafeAccount[] = [];
  try {
    list = (JSON.parse(localStorage.getItem(KNOWN) || "[]") as SafeAccount[]).map(reread);
  } catch {}
  const cur = loadAccount(); // the open wallet from before this list existed
  if (cur && !list.some(k => sameAccount(k, cur))) list.unshift(cur);
  return list;
}
function saveKnown(list: SafeAccount[]) {
  try {
    localStorage.setItem(KNOWN, JSON.stringify(list));
  } catch {}
}
export function forgetKnown(a: SafeAccount) {
  saveKnown(knownAccounts().filter(k => !sameAccount(k, a)));
}

/** The name the user gave this wallet (synced encrypted to its passkey's devices: lib/walletName.ts), or null: it has no name, it shows as its address. */
export function loadWalletName(address: Address): string | null {
  try {
    return localStorage.getItem(`iws.name.${address.toLowerCase()}`);
  } catch {
    return null;
  }
}
export function saveWalletName(address: Address, name: string | null) {
  try {
    if (name) localStorage.setItem(`iws.name.${address.toLowerCase()}`, name);
    else localStorage.removeItem(`iws.name.${address.toLowerCase()}`);
  } catch {}
}
/**
 * Signers this browser knows by name: people invited with their own passkey (components/safe/Join.tsx). A passkey
 * signer that's in here is someone else's Face ID, not the wedgie. Per wallet, this browser only.
 */
export type SignerInfo = { name?: string; passkey?: boolean; wallet?: Address }; // wallet: their Instant Wallet (passkeyHome)
export function loadSigners(safe: Address): Record<string, SignerInfo> {
  try {
    return JSON.parse(localStorage.getItem(`iws.signers.${safe.toLowerCase()}`) || "{}");
  } catch {
    return {};
  }
}
export function saveSigner(safe: Address, signer: Address, info: SignerInfo) {
  try {
    const m = loadSigners(safe);
    m[signer.toLowerCase()] = { ...m[signer.toLowerCase()], ...info };
    localStorage.setItem(`iws.signers.${safe.toLowerCase()}`, JSON.stringify(m));
  } catch {}
}

// The invited signers an owner named on another device (app/api/safe/signers, signed with their Face ID): asked once
// per page per wallet, then kept in this browser like one added here. A failed ask is tried again a minute later.
const friendsAsked = new Map<string, Promise<void>>();
export function syncFriends(safe: Address): Promise<void> {
  const k = safe.toLowerCase();
  let p = friendsAsked.get(k);
  if (!p) {
    p = fetch(`/api/safe/signers?safe=${safe}`)
      .then(r => (r.ok ? r.json() : Promise.reject(new Error("friends"))))
      .then(j => {
        for (const f of Array.isArray(j?.friends) ? j.friends : []) {
          if (!isHex(f?.x) || !isHex(f?.y) || f.x.length !== 66 || f.y.length !== 66) continue;
          // the signer and the wallet are worked out from the key here, never taken from the answer
          saveSigner(safe, rememberHome(f), { name: typeof f.name === "string" ? f.name.slice(0, 40) : undefined, passkey: true, wallet: passkeyHome(f) });
        }
      })
      .catch(() => void setTimeout(() => friendsAsked.delete(k), 60_000));
    friendsAsked.set(k, p);
  }
  return p;
}

export type Recovery = { newOwners: Address[]; newThreshold: number; executeAfter: number; approvals: number } | null;
/** One enabled recovery module: who can recover, after how long, and its running request. */
export type RecoveryOn = { module: Address; days: number; guardians: Address[] | null; request: Recovery };

/** One chain's view of the wallet. */
export type ChainState = {
  chainId: number;
  deployed: boolean;
  owners: Address[];
  threshold: number;
  nonce: bigint;
  guardians: Address[] | null; // your own recovery address(es), on recoveryModule (null = couldn't read them)
  recoveryModule: Address; // where your own recovery address goes: 7 days, or 14 once the wedgie is paired
  recoveryDays: number;
  recoveries: RecoveryOn[]; // every recovery module on (with the wedgie: 14 days for yours, 60 for the DAO)
  stored: Record<Address, Address[]> | null; // each recovery module's guardians, on or off (null = a read failed)
  has60: boolean; // the 60-day module is deployed on this chain
  modules: Address[]; // every module on (the order matters to turn one off)
  strangers: Address[]; // modules this app didn't put there: they can move everything without signatures
  guard: Address | null; // a guard: it can block every transaction (this app never sets one)
  recovery: Recovery; // the first running request (recoveries has each)
  roles: Address | null; // enabled Roles modifier (the burner's budget)
  staleBudget: boolean; // Roles is on and some other key is its member (a lost phone's budget, after a recovery)
  rolesMembers: Address[] | null; // the keys with a burner budget (null = couldn't read)
  rolesDeployed: boolean;
  budget: { usdc: bigint; eth: bigint; usdcMax: bigint; ethMax: bigint; feeUsdc: bigint | null } | null;
  hasHot: boolean;
  hasWedgie: boolean;
  hot?: Address; // the first owner that's an account (signs through a browser wallet), when there is one
  wedgie?: Address; // the wedgie's first owner slot, when it's on
  wedgieSlots: Address[]; // every owner the wedgie signs for (older wallets: 2 slots, newer: 1)
  wedgieHomes: Record<string, Address>; // each wedgie slot (lowercase) → the address on that wedgie's own screen
  pqWedgies: Record<string, PQWedgie>; // each wedgie slot (lowercase) that is a post-quantum wedgie's → its two keys
  wallets: Address[]; // every owner that signs through a browser wallet (MetaMask, a Ledger, a paper seed in a wallet)
  friends: Address[]; // other people's passkeys (invited: loadSigners), who sign from a transaction's link
  level: 1 | 2 | 3; // how many signing devices: this phone, + a browser wallet, + the wedgie
  pq?: PQKey; // this passkey's owner here is the both-keys signer (the passkey AND this leanSPHINCS key): upgraded
  allowances: boolean; // Safe's AllowanceModule is on (lib/safe/repeat.ts): other wallets can take what the owner gave them
  repeat: boolean; // standing orders are on (lib/safe/repeat.ts): the handler and its checker of CoW orders
};

/** The both-keys signer among `owners` that names this passkey's signer, and its leanSPHINCS key: read from the
 * contracts themselves (BothSigner.curve and .slh, LeanKey.P and .root), then worked out again from the keys, so a
 * contract that only claims to be one is not taken. No Face ID. */
async function findPQ(chainId: number, a: SafeAccount, owners: Address[]): Promise<PQKey | undefined> {
  if (!hasPasskey(a) || !owners.length) return undefined;
  const pc = publicClient(chainId);
  const call = (address: Address, ab: any, functionName: string) => ({ address, abi: ab, functionName }) as any;
  const r1 = (await pc.multicall({ multicallAddress: MULTICALL3, allowFailure: true, batchSize: 0, contracts: owners.flatMap(o => [call(o, bothAbi, "curve"), call(o, bothAbi, "slh")]) })) as { status: string; result?: any }[];
  const plain = signerAddress(a.qx, a.qy).toLowerCase();
  for (let i = 0; i < owners.length; i++) {
    const [curve, slh] = [r1[2 * i], r1[2 * i + 1]];
    if (curve.status !== "success" || slh.status !== "success" || String(curve.result).toLowerCase() !== plain) continue;
    const r2 = (await pc.multicall({ multicallAddress: MULTICALL3, allowFailure: true, batchSize: 0, contracts: [call(slh.result, leanKeyAbi, "P"), call(slh.result, leanKeyAbi, "root")] })) as { status: string; result?: any }[];
    const pq = r2[0].status === "success" && r2[1].status === "success" ? pqKeyOf({ seed: r2[0].result, root: r2[1].result }) : undefined;
    // on which build of the verifier: the newest first
    for (let v = LEAN_CODES.length - 1; pq && v >= 0; v--) if (pqSignerAddress(a.qx, a.qy, onVer(pq, v)).toLowerCase() === owners[i].toLowerCase()) return onVer(pq, v);
  }
  return undefined;
}

/**
 * Is `owner` a post-quantum wedgie's owner contract? Its two keys, or undefined. The one this browser paired is
 * worked out with no call. Any other is asked once: the contract names its two halves (BothSigner.curve and .slh),
 * they give the keys (the P-256 signer's code, LeanKey.P and .root), and only an owner at the address those keys make
 * the wedgie's way counts. The contracts can't change, so an answer is kept for the page's life.
 */
const pqWedgieSeen = new Map<string, Promise<PQWedgie | undefined>>();
export function pqWedgieHere(chainId: number, owner: Address, paired?: PQWedgie): Promise<PQWedgie | undefined> {
  const mine = paired && pqWedgieAt(paired, owner);
  if (mine) return Promise.resolve(mine);
  const key = `${chainId}:${owner.toLowerCase()}`;
  let p = pqWedgieSeen.get(key);
  if (!p) {
    p = (async () => {
      const pc = publicClient(chainId);
      const call = (address: Address, ab: any, functionName: string) => ({ address, abi: ab, functionName }) as any;
      const r1 = (await pc.multicall({ multicallAddress: MULTICALL3, allowFailure: true, batchSize: 0, contracts: [call(owner, bothAbi, "curve"), call(owner, bothAbi, "slh")] })) as { status: string; result?: any }[];
      if (r1[0].status !== "success" || r1[1].status !== "success") return undefined;
      const [r2, code] = await Promise.all([
        pc.multicall({ multicallAddress: MULTICALL3, allowFailure: true, batchSize: 0, contracts: [call(r1[1].result, leanKeyAbi, "P"), call(r1[1].result, leanKeyAbi, "root")] }) as Promise<{ status: string; result?: any }[]>,
        codeOnce(chainId, r1[0].result),
      ]);
      const pq = r2[0].status === "success" && r2[1].status === "success" ? pqKeyOf({ seed: r2[0].result, root: r2[1].result }) : undefined;
      const k = keyFromCode(code);
      return pq && k ? pqWedgieAt({ ...k, pq }, owner) : undefined;
    })();
    pqWedgieSeen.set(key, p);
    p.catch(() => pqWedgieSeen.delete(key)); // a failed read is asked again
  }
  return p;
}

export async function readChain(chainId: number, a0: SafeAccount): Promise<ChainState> {
  let a = a0; // as this network sees the account, once its owners are read
  const pc = publicClient(chainId);
  const safe = a.address;
  // a failed read throws (the caller keeps what it knew): guessing "not deployed" would show a live wallet as a new one
  // codeOnce: code that's there is asked once per page, not every 12 s on every chain
  const [code, code60] = await Promise.all([codeOnce(chainId, safe), codeOnce(chainId, RECOVERY_60D).catch(() => undefined)]);
  // an EIP-7702 delegation (0xef0100…) is a plain address that lent its code to a contract, never a Safe (Austin
  // 11-16: bearbuyer.eth, delegated to MetaMask's smart account on Arbitrum, was read as a Safe, and Max did nothing)
  const deployed = !!code && code !== "0x" && !code.startsWith("0xef0100");
  const has60 = !!code60 && code60 !== "0x";
  if (!deployed)
    return {
      chainId,
      deployed,
      // (a Safe opened by its address that isn't on this network: nothing here, not a new Instant Wallet's setup)
      owners: a.recovered || a.watch ? [] : [a.burnerSigner],
      threshold: 1,
      nonce: 0n,
      guardians: a.watch ? null : [DAO],
      recoveryModule: RECOVERY_7D,
      recoveryDays: 7,
      recoveries: a.watch ? [] : [{ module: RECOVERY_7D, days: 7, guardians: [DAO], request: null }],
      stored: a.watch ? null : { [RECOVERY_7D]: [DAO] },
      has60,
      modules: a.watch ? [] : [RECOVERY_7D],
      strangers: [],
      guard: null,
      recovery: null,
      roles: null,
      staleBudget: false,
      rolesMembers: null,
      rolesDeployed: false,
      budget: null,
      hasHot: false,
      hasWedgie: false,
      wedgieSlots: [],
      wedgieHomes: {},
      pqWedgies: {},
      wallets: [],
      friends: [],
      level: 1,
      repeat: false,
      allowances: false,
    };
  const roles = rolesAddress(safe);
  // everything in one call (Multicall3), not 16 calls per chain every 12 s. The guard's slot is in it (last); Roles' code rides along.
  const PAGE = ["0x0000000000000000000000000000000000000001", 20n] as const;
  const c = (address: Address, ab: any, functionName: string, args: readonly unknown[] = []) => ({ address, abi: ab, functionName, args }) as any;
  const [res, rolesCode] = await Promise.all([
    pc.multicall({
      multicallAddress: MULTICALL3,
      allowFailure: true,
      batchSize: 0, // one eth_call, never split
      contracts: [
        c(safe, abi.safe, "getOwners"),
        c(safe, abi.safe, "getThreshold"),
        c(safe, abi.safe, "nonce"),
        c(safe, abi.safe, "isModuleEnabled", [roles]),
        c(safe, abi.safe, "getModulesPaginated", PAGE),
        ...RECOVERY_MODULES.flatMap(m => [c(m, abi.recovery, "getGuardians", [safe]), c(m, abi.recovery, "getRecoveryRequest", [safe])]),
        c(roles, abi.roles, "getModulesPaginated", PAGE),
        c(roles, abi.roles, "allowances", [KEY_USDC]),
        c(roles, abi.roles, "allowances", [KEY_ETH]),
        c(roles, abi.roles, "allowances", [KEY_FEE_USDC]),
        c(safe, abi.safe, "getStorageAt", [BigInt(HANDLER_SLOT), 1n]),
        c(EXT_HANDLER, repeatAbi, "domainVerifiers", [safe, cowDomain(chainId)]),
        c(safe, abi.safe, "getStorageAt", [BigInt(GUARD_SLOT), 1n]),
      ],
    }) as Promise<{ status: "success" | "failure"; result?: any }[]>,
    codeOnce(chainId, roles).catch(() => undefined),
  ]);
  const opt = (k: number) => (res[k].status === "success" ? res[k].result : null); // a read that may fail: null
  // the wallet's own reads must all land: a guess here is a wrong wallet on screen (the caller keeps what it knew)
  const must = (k: number) => {
    if (res[k].status !== "success") throw new Error("Couldn't read the wallet. Try again.");
    return res[k].result;
  };
  const [owners, threshold, nonce, rolesOn, mods] = [must(0), must(1), must(2), must(3), must(4)];
  const o = (owners as string[]).map(x => getAddress(x));
  // which of this passkey's signers is the owner here: the plain one, or after an upgrade the both-keys one. What
  // the account remembers is checked against the owners; a browser that never saw the upgrade asks the contracts
  const isOwner = (x: Address) => o.some(y => y.toLowerCase() === x.toLowerCase());
  const kept = onChain(a0, chainId);
  let pq = kept.burnerSigner !== a0.burnerSigner && isOwner(kept.burnerSigner) ? kept.pq : undefined;
  // moved to another build of the verifier since the account was saved: the same key, worked out here
  if (!pq && a0.pq && hasPasskey(a0)) pq = LEAN_CODES.map((_, v) => onVer(a0.pq!, v)).reverse().find(p => isOwner(pqSignerAddress(a0.qx, a0.qy, p)));
  if (pq) a = onChain(a0, chainId, { pq });
  if (!pq) {
    if (!isOwner(a0.burnerSigner) && !a0.watch) pq = await findPQ(chainId, a0, o.filter(x => !slotsOf(a0).includes(x.toLowerCase()))).catch(() => undefined);
    if (pq) a = onChain(a0, chainId, { pq });
  }
  const guardWord = opt(res.length - 1) as Hex | null;
  const handlerWord = opt(res.length - 3) as Hex | null;
  const checker = opt(res.length - 2) as string | null;
  const repeat = !!handlerWord && size(handlerWord) === 32 && BigInt(handlerWord) === BigInt(EXT_HANDLER) && !!checker && checker.toLowerCase() === COMPOSABLE_COW.toLowerCase();
  const guard = guardWord && size(guardWord) === 32 && BigInt(guardWord) ? getAddress(`0x${guardWord.slice(-40)}`) : null;
  const modules = (mods[0] as string[]).map(x => getAddress(x));
  // your own recovery address: the 14-day module once it's on, else the 7-day one
  const rm = modules.includes(RECOVERY_14D) ? RECOVERY_14D : RECOVERY_7D;
  const recs = RECOVERY_MODULES.map((m, k) => {
    const g = opt(5 + 2 * k);
    return { module: m, days: RECOVERY_DAYS[m], guardians: g ? (g as string[]).map(x => getAddress(x)) : null, request: toRecovery(opt(6 + 2 * k)) };
  });
  const recoveries = recs.filter(r => modules.includes(r.module));
  const stored = recs.every(r => r.guardians) ? Object.fromEntries(recs.map(r => [r.module, r.guardians!])) : null;
  let budget: ChainState["budget"] = null;
  const at = 5 + 2 * RECOVERY_MODULES.length; // Roles' reads start here
  const rm0 = opt(at);
  const members: Address[] | null = rolesCode && rolesCode !== "0x" ? (rm0 ? (rm0[0] as string[]).map(x => getAddress(x)) : null) : [];
  const member = !!members?.some(m => m.toLowerCase() === a.burnerSigner.toLowerCase());
  if (rolesOn && member) {
    const [u, e, f] = [opt(at + 1), opt(at + 2), opt(at + 3)];
    // the fee allowance: null on a wallet set up before it existed (its USDC fee still comes off the limit)
    if (u && e) budget = { usdc: avail(u), eth: avail(e), usdcMax: u[1], ethMax: e[1], feeUsdc: f && f[2] > 0n ? avail(f) : null };
  }
  const g = recs.find(r => r.module === rm)!.guardians;
  // every owner but this phone's key: a passkey signer proxy (236 bytes) is the wedgie (this device may never have
  // paired it), anything else signs through a browser wallet
  const slots = slotsOf(a);
  const others = o.filter(x => x.toLowerCase() !== a.burnerSigner.toLowerCase());
  const codes = await Promise.all(others.map(x => (slots.includes(x.toLowerCase()) ? (`0x${"00".repeat(PASSKEY_SIGNER_SIZE)}` as Hex) : codeOnce(chainId, x))));
  // (no catch there: a failed read once made a wedgie a browser wallet for a refresh: wrong level, wrong fee kind, "fee too low")
  const isPasskey = (i: number) => !!codes[i] && codes[i] !== "0x" && size(codes[i]!) === PASSKEY_SIGNER_SIZE;
  // a passkey signer this browser doesn't know: another device may have invited them (else it reads as a wedgie)
  const mine = () => (typeof window === "undefined" ? {} : loadSigners(safe));
  if (typeof window !== "undefined" && others.some((x, i) => isPasskey(i) && !slots.includes(x.toLowerCase()) && !mine()[x.toLowerCase()]?.passkey)) await syncFriends(safe);
  const known = mine();
  const friend = (x: Address) => !!known[x.toLowerCase()]?.passkey && !slots.includes(x.toLowerCase());
  const friends = others.filter((x, i) => isPasskey(i) && friend(x));
  // a contract that isn't a passkey's signer may be a post-quantum wedgie's owner (both of its keys): it signs as a
  // wedgie does. Its address is on its own screen, so it is shown as it is
  const pqWedgies: Record<string, PQWedgie> = {};
  if (isPQ())
    await Promise.all(
      others.map(async (x, i) => {
        if (isPasskey(i) || !codes[i] || codes[i] === "0x") return;
        const k = await pqWedgieHere(chainId, x, a.pqWedgie);
        if (k) pqWedgies[x.toLowerCase()] = k;
      }),
    );
  const wedgieSlots = others.filter((x, i) => (isPasskey(i) && !friend(x)) || !!pqWedgies[x.toLowerCase()]);
  const wallets = others.filter((x, i) => !isPasskey(i) && !pqWedgies[x.toLowerCase()]);
  // the address the person sees on the wedgie: from the paired key, or read out of its signer contract's code
  const wedgieHomes: Record<string, Address> = {};
  wedgieSlots.forEach(x => {
    const i = others.indexOf(x);
    const k = slots.includes(x.toLowerCase()) ? a.wedgie : keyFromCode(codes[i]);
    if (k) wedgieHomes[x.toLowerCase()] = wedgieHome(k);
  });
  // what a send of this wallet carries here, for a fee shown before anything is prepared (lib/pq.ts): this
  // browser's own signer first, then the others up to the threshold, post-quantum ones counted
  if (isPQ()) {
    const mine = o.some(x => x.toLowerCase() === a.burnerSigner.toLowerCase());
    const more = Object.keys(pqWedgies).length;
    notePQSigs(chainId, safe, mine ? (pq ? 1 : 0) + Math.min(Math.max(Number(threshold) - 1, 0), more) : Math.min(Number(threshold), more));
  }
  const hasWedgie = wedgieSlots.length > 0;
  const hot = wallets[0];
  const hasHot = !!hot;
  const wedgie = wedgieSlots[0];
  const level = (1 + Number(hasHot) + Number(hasWedgie)) as ChainState["level"];
  return {
    chainId,
    deployed,
    owners: o,
    threshold: Number(threshold),
    nonce,
    guardians: g,
    recoveryModule: rm,
    recoveryDays: RECOVERY_DAYS[rm],
    recoveries,
    stored,
    has60,
    modules,
    strangers: modules.filter(m => !RECOVERY_DAYS[m] && m.toLowerCase() !== roles.toLowerCase() && m.toLowerCase() !== ALLOWANCE_MODULE.toLowerCase()),
    guard,
    recovery: recoveries.find(r => r.request)?.request ?? null,
    roles: rolesOn ? roles : null,
    staleBudget: !!rolesOn && !!members && members.some(m => m.toLowerCase() !== a.burnerSigner.toLowerCase()),
    rolesMembers: members,
    rolesDeployed: !!rolesCode && rolesCode !== "0x",
    budget,
    hasHot,
    hasWedgie,
    hot,
    wedgie,
    wedgieSlots,
    wedgieHomes,
    pqWedgies,
    wallets,
    friends,
    level,
    repeat,
    ...(pq ? { pq } : {}),
    allowances: modules.some(m => m.toLowerCase() === ALLOWANCE_MODULE.toLowerCase()),
  };
}
const slotsOf = (a: SafeAccount) => (a.wedgie ? wedgieSigners(a.wedgie).map(x => x.toLowerCase()) : []);

function toRecovery(req: any): Recovery {
  return req && Number(req.executeAfter) > 0
    ? {
        newOwners: req.newOwners.map((x: string) => getAddress(x)),
        newThreshold: Number(req.newThreshold),
        executeAfter: Number(req.executeAfter) * 1000,
        approvals: Number(req.guardiansApprovalCount),
      }
    : null;
}

/** With the wedgie: the DAO on the 60-day module (else wherever it is, on an older or wedgie-less wallet). */
export const daoDays = (st: ChainState) => st.recoveries.find(r => r.guardians?.some(g => g.toLowerCase() === DAO.toLowerCase()))?.days ?? null;

/** Zodiac Roles allowance available now: balance plus refills since the last timestamp, capped at maxRefill. */
function avail(x: readonly [bigint, bigint, bigint, bigint, bigint]): bigint {
  const [refill, maxRefill, period, balance, timestamp] = x;
  if (period === 0n) return balance;
  const now = BigInt(Math.floor(Date.now() / 1000));
  const elapsed = now > timestamp ? (now - timestamp) / period : 0n;
  const b = balance + elapsed * refill;
  return b > maxRefill ? (balance > maxRefill ? balance : maxRefill) : b;
}

/** A network's signers as one string: two networks with the same one are in the same group. */
export const signersKey = (s: { owners: Address[]; threshold: number }) => `${s.threshold}:${s.owners.map(o => o.toLowerCase()).sort().join()}`;

/**
 * Networks grouped by their signers (the same "2 of 4" and the same people), most money first: Home's row under the
 * balance and Settings' copy buttons (Austin 11-15/16). Only networks with coins on them; `safeOnly` (a watched
 * address): only where it is a Safe on chain, so a plain or 7702 account has none.
 */
export function signerGroups<T extends SignerRow>(states: T[], assets: { chainId: number; usd?: number | null }[], safeOnly = false): T[][] {
  const usdOn = (id: number) => assets.filter(a => a.chainId === id).reduce((t, a) => t + (a.usd ?? 0), 0);
  const sum = (l: T[]) => l.reduce((t, s) => t + usdOn(s.chainId), 0);
  const g: Record<string, T[]> = {};
  for (const s of states) if (assets.some(a => a.chainId === s.chainId) && (!safeOnly || s.deployed)) (g[signersKey(s)] ??= []).push(s);
  return Object.values(g)
    .map(l => l.sort((a, b) => usdOn(b.chainId) - usdOn(a.chainId)))
    .sort((a, b) => sum(b) - sum(a));
}

/** What a signers row needs of a network. */
export type SignerRow = Pick<ChainState, "chainId" | "owners" | "threshold" | "deployed">;

/**
 * Every network's state as last read, kept in this browser: the next open knows at once which networks the wallet is
 * on and who signs there, and each network's fresh read replaces its part (Austin 11-30: with a slow node the wallet
 * took seconds to know it was on Ethereum). A nonce is never taken from here: signing reads it fresh (`freshNonce`).
 */
const WAS = (a: Address) => `iws.states.${a.toLowerCase()}`;
export function loadStatesWas(a: Address): ChainState[] {
  try {
    const l = JSON.parse(localStorage.getItem(WAS(a)) || "[]", (_, v) => (v && typeof v === "object" && typeof v.$n === "string" ? BigInt(v.$n) : v));
    return Array.isArray(l) ? l.filter(x => typeof x?.chainId === "number" && Array.isArray(x.owners) && typeof x.threshold === "number" && Array.isArray(x.recoveries)) : [];
  } catch {
    return [];
  }
}
export function saveStatesWas(a: Address, states: ChainState[]) {
  try {
    localStorage.setItem(WAS(a), JSON.stringify(states, (_, v) => (typeof v === "bigint" ? { $n: v.toString() } : v)));
  } catch {}
}

/**
 * Every chain's state; `skip` leaves chains out (the caller keeps what it knew of them). `onEach` gets each network
 * the moment it is read: one slow network (a node over Tor: 12 s cold, measured 11-30) never holds up the others.
 */
export async function readAll(a: SafeAccount, skip?: Set<number>, onEach?: (s: ChainState) => void): Promise<ChainState[]> {
  return Promise.all(
    CHAINS.filter(c => !skip?.has(c.id)).map(c =>
      readChain(c.id, a)
        .then(s => (s && onEach?.(s), s))
        .catch(() => null),
    ),
  ).then(r => r.filter((x): x is ChainState => !!x));
}

/** SafeWebAuthnSignerProxy's runtime size (the burner and both wedgie slots; checked on a Base fork 2026-10-06). */
const PASSKEY_SIGNER_SIZE = 236;

/** A passkey signer proxy's key, from its runtime code (immutables: x at byte 0x4d, y at 0x27). */
export function keyFromCode(code?: Hex): { x: Hex; y: Hex } | undefined {
  if (!code || size(code) !== PASSKEY_SIGNER_SIZE) return undefined;
  const at = (o: number) => `0x${code.slice(2 + o * 2, 2 + (o + 32) * 2)}` as Hex;
  return { x: at(0x4d), y: at(0x27) };
}

export const salt = (): Hex => keccak256(toBytes(`${Date.now()}-${Math.random()}`));
export { zeroAddress };
