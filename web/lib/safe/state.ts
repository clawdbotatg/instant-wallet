import { type Address, type Hex, getAddress, isHex, keccak256, size, toBytes, toHex, zeroAddress } from "viem";
import { ALLOWANCE_MODULE, COMPOSABLE_COW, EXT_HANDLER, cowDomain, repeatAbi } from "./repeat";
import { CHAINS, codeOnce, publicClient } from "../chains";
import { DAO, KEY_ETH, KEY_FEE_USDC, KEY_USDC, MULTICALL3, RECOVERY_14D, RECOVERY_60D, RECOVERY_7D, RECOVERY_DAYS, RECOVERY_MODULES } from "./config";
import { abi, rolesAddress, safeAddress, signerAddress } from "./core";
import { VERIFIERS_SLOT2 } from "./config";
import { BL, blAbi, blAddress, passkeySigner } from "../bl/core";

/** New wallets here are Bootloader wallets (lib/bl/core.ts), not Safes. A wallet keeps what it was made as. */
export const BOOTLOADER = process.env.NEXT_PUBLIC_BOOTLOADER === "1";

/** This device's wallet: the burner passkey, and what it learned about the other keys. Stored in localStorage. */
export type SafeAccount = {
  credentialId: string;
  qx: Hex;
  qy: Hex;
  burnerSigner: Address;
  address: Address;
  hot?: Address; // MetaMask etc., once added
  wedgie?: { x: Hex; y: Hex }; // the wedgie's key, once paired
  paper?: Address; // the paper seed's address, once it's the recovery address
  recovered?: boolean; // a new phone taking over an existing wallet: `address` is that wallet, not this key's own
  watch?: boolean; // a Safe opened by its address (/0x…, /name.eth), not this browser's own wallet: never saved
  me?: Address; // the signer a browser wallet here holds (found connected, or after Connect)
  bl?: boolean; // a Bootloader wallet (lib/bl/core.ts): the passkey alone, no Safe
};

/** credentialId of an account with no passkey here: a Safe opened by its address. */
export const WATCH = "watch";
export const hasPasskey = (a: SafeAccount) => a.credentialId !== WATCH;
/** Any Safe by its address. It signs with whatever this browser turns out to hold (lib/safe/send.ts `own`). */
export const watchAccount = (address: Address): SafeAccount => ({ credentialId: WATCH, qx: "0x", qy: "0x", burnerSigner: zeroAddress, address: getAddress(address), watch: true });
/** A Safe opened by its address that one of this browser's passkeys is a signer on: that passkey signs for it. */
export const watchWith = (k: SafeAccount, address: Address): SafeAccount => ({ ...accountFor(k.credentialId, k.qx, k.qy, address), wedgie: k.wedgie, watch: true });

export function accountFor(credentialId: string, qx: Hex, qy: Hex, recovering?: Address, bl = BOOTLOADER && !recovering): SafeAccount {
  const burnerSigner = signerAddress(qx, qy);
  if (bl) return { credentialId, qx, qy, burnerSigner, address: blAddress([passkeySigner(qx, qy)]), bl: true };
  if (recovering) return { credentialId, qx, qy, burnerSigner, address: getAddress(recovering), recovered: true };
  return { credentialId, qx, qy, burnerSigner, address: safeAddress(burnerSigner) };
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
export function loadAccount(): SafeAccount | null {
  try {
    const v = localStorage.getItem(KEY);
    if (!v) return null;
    const a = JSON.parse(v) as SafeAccount;
    // addresses are recomputed, never trusted from storage (except a recovered wallet's, which no key derives)
    return { ...a, ...accountFor(a.credentialId, a.qx, a.qy, a.recovered ? a.address : undefined, !!a.bl) };
  } catch {
    return null;
  }
}
export function saveAccount(a: SafeAccount | null) {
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
    list = (JSON.parse(localStorage.getItem(KNOWN) || "[]") as SafeAccount[]).map(a => ({
      ...a,
      ...accountFor(a.credentialId, a.qx, a.qy, a.recovered ? a.address : undefined, !!a.bl),
    }));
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
  wallets: Address[]; // every owner that signs through a browser wallet (MetaMask, a Ledger, a paper seed in a wallet)
  friends: Address[]; // other people's passkeys (invited: loadSigners), who sign from a transaction's link
  level: 1 | 2 | 3; // how many signing devices: this phone, + a browser wallet, + the wedgie
  allowances: boolean; // Safe's AllowanceModule is on (lib/safe/repeat.ts): other wallets can take what the owner gave them
  repeat: boolean; // standing orders are on (lib/safe/repeat.ts): the handler and its checker of CoW orders
};

export async function readChain(chainId: number, a: SafeAccount): Promise<ChainState> {
  if (a.bl) return readBl(chainId, a);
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
  const o = (owners as string[]).map(x => getAddress(x));
  const g = recs.find(r => r.module === rm)!.guardians;
  // every owner but this phone's key: a passkey signer proxy (236 bytes) is the wedgie (this device may never have
  // paired it), anything else signs through a browser wallet
  const slots = a.wedgie ? wedgieSigners(a.wedgie).map(x => x.toLowerCase()) : [];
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
  const wedgieSlots = others.filter((x, i) => isPasskey(i) && !friend(x));
  const wallets = others.filter((_, i) => !isPasskey(i));
  // the address the person sees on the wedgie: from the paired key, or read out of its signer contract's code
  const wedgieHomes: Record<string, Address> = {};
  wedgieSlots.forEach(x => {
    const i = others.indexOf(x);
    const k = slots.includes(x.toLowerCase()) ? a.wedgie : keyFromCode(codes[i]);
    if (k) wedgieHomes[x.toLowerCase()] = wedgieHome(k);
  });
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
    wallets,
    friends,
    level,
    repeat,
    allowances: modules.some(m => m.toLowerCase() === ALLOWANCE_MODULE.toLowerCase()),
  };
}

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

// ERC-1967's implementation slot: which contract the Bootloader proxy runs now
const IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

/** A Bootloader wallet on one chain: one key (this passkey), no modules. `deployed` = InstantAccount is installed
 * (a bare proxy still on Bootloader counts as not yet: the first send installs it). */
async function readBl(chainId: number, a: SafeAccount): Promise<ChainState> {
  const pc = publicClient(chainId);
  const word = await pc.getStorageAt({ address: a.address, slot: IMPL_SLOT });
  const impl = word && size(word) === 32 ? getAddress(`0x${word.slice(-40)}`) : zeroAddress;
  const deployed = impl === getAddress(BL.instantAccount);
  const nonce = deployed ? await pc.readContract({ address: a.address, abi: blAbi, functionName: "nonce" }) : 0n;
  return {
    chainId,
    deployed,
    owners: [a.burnerSigner],
    threshold: 1,
    nonce,
    guardians: [],
    recoveryModule: zeroAddress,
    recoveryDays: 0,
    recoveries: [],
    stored: {},
    has60: false,
    modules: [],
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
    wallets: [],
    friends: [],
    level: 1,
    repeat: false,
    allowances: false,
  };
}
