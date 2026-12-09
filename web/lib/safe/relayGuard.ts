import "server-only";
import { type Address, type Hex, keccak256, size, slice } from "viem";
import { MODULE_FACTORY, MULTICALL3, PASSKEY_FACTORY, RECOVERY_MODULES, ROLES_MASTERCOPY } from "./config";
import { type Call, rolesAddress } from "./core";
import { POPULAR, approvesRouter, checkSwap, isSwapTarget } from "./swap";
import { repeatCall } from "./repeat";
import { StoreDown, kv as store } from "../kv";

/**
 * The relay's defences (review 2026-10-06): it pays gas up front, so it must not be made to pay for nothing.
 *   - only Instant Wallet shapes: token transfers, plain ETH sends, the wallet's own changes, and swaps through a
 *     known router that pay this wallet with no approval left behind; arbitrary calls only in an owner-signed
 *     batch from a site (WalletConnect), never into the wallet itself, and its reverts count like a swap's
 *   - one submission per signed tx (a reverted Safe tx keeps its nonce, so a signed body could be replayed)
 *   - rate limits per IP and per wallet; a wallet whose relayed tx reverted is refused for a day, and its IP after
 *     three in a day
 *   - one send at a time per chain (relayer nonces)
 * Audit 2026-11-13 (it paid for sends that never paid it):
 *   - the wallet must be a Safe: a proxy we know on a singleton we know (ourSafeCheck), or not deployed yet and made
 *     from the key the request carries. Anything else could "succeed" without paying
 *   - one send in flight per wallet (takeTurn), and one per signed tx whatever bytes trail its signatures
 *   - a send that wasn't paid counts like one that failed; a wallet with no deployed past gets no free failures
 *     from its IP; over a day's lost gas, swaps and sites' calls are only sent for wallets that have sent before
 * State lives in the one store (lib/kv.ts, keys "iws:relay:").
 */

// the one store (lib/kv.ts); with none set up in production the relay says so with a 503
const kv = (cmd: (string | number)[]): Promise<any> =>
  store(cmd).catch(e => {
    throw e?.message === "storage not configured" ? new RelayRefused("relay storage not configured", 503) : e instanceof StoreDown ? new RelayRefused("The relay is down. Try again later.", 503) : e;
  });

const P = "iws:relay:";

/** First caller wins (SET NX). */
export async function once(key: string, ttlSec: number): Promise<boolean> {
  return (await kv(["SET", P + key, 1, "NX", "EX", ttlSec])) === "OK";
}

/** Take a once() back: what it guarded didn't happen after all. */
export const forget = (key: string) => kv(["DEL", P + key]).catch(() => {});

async function bump(key: string, ttlSec: number): Promise<number> {
  // the life first, then the count: INCR then EXPIRE left a counter that never expired if the second call failed,
  // and that IP or wallet was refused for good
  await kv(["SET", P + key, 0, "EX", ttlSec, "NX"]);
  return Number(await kv(["INCR", P + key]));
}

export async function flagged(key: string): Promise<boolean> {
  return (await kv(["GET", P + key])) !== null;
}

export async function flag(key: string, ttlSec: number) {
  await kv(["SET", P + key, 1, "EX", ttlSec]);
}

/** A JSON value kept for a while (the shared tx queue, an invite). */
export async function stash(key: string, v: unknown, ttlSec: number) {
  await kv(["SET", P + key, JSON.stringify(v), "EX", ttlSec]);
}
export async function unstash<T>(key: string): Promise<T | null> {
  const v = await kv(["GET", P + key]);
  try {
    return v === null ? null : (JSON.parse(v) as T);
  } catch {
    return null;
  }
}
/** Several kept values in one request to the store. */
export async function unstashAll(keys: string[]): Promise<unknown[]> {
  const vs: (string | null)[] = await kv(["MGET", ...keys.map(k => P + k)]);
  return vs.map(v => {
    try {
      return v === null ? null : JSON.parse(v);
    } catch {
      return null;
    }
  });
}
export async function drop(key: string) {
  await kv(["DEL", P + key]);
}

export class RelayRefused extends Error {
  status: number;
  constructor(message: string, status = 429) {
    super(message);
    this.status = status;
  }
}

export async function admit(ip: string, safe: Address) {
  if (await flagged(`badip:${ip}`)) throw new RelayRefused("Sends from here failed on chain today. Try again tomorrow.");
  if (await flagged(`bad:${safe}`)) throw new RelayRefused("This wallet's last relayed transaction failed on chain. Try again tomorrow.");
  // per IP: the relay route's own cap (240 an hour). A room on one Wi-Fi is one IP, and 60 an hour was a small room.
  if ((await bump(`safe:${safe}`, 3600)) > 40) throw new RelayRefused("Too many sends from this wallet this hour.");
}

/** Reverts from one IP in a day before the IP itself is refused. */
export const IP_REVERTS = 3;

/**
 * A relayed tx reverted: refuse that wallet for a day (no global pause: it would be a free outage).
 * A swap or a site's call can revert honestly (the price moved past the slippage between the estimate and the
 * block): the third one in a day counts.
 * The IP is refused only at its third revert in a day: a room on one Wi-Fi is one IP, and one person's failed send
 * locked everyone out. Three still stops someone making a new wallet for each try.
 */
export async function reverted(safe: Address, ip: string, swap = false, fresh = false) {
  const forgiven = swap && (await bump(`swaprev:${safe}`, 86_400)) < 3;
  // a wallet that wasn't deployed before this send costs nothing to make: forgiving each new one its first two
  // failures was a free failure per key (audit IW-9). Its failures count against where it came from; the wallet
  // itself (a new person's first swap that slipped) may still try again
  if (forgiven && !fresh) return;
  if (!forgiven) await flag(`bad:${safe}`, 86_400);
  if ((await bump(`iprev:${ip}`, 86_400)) >= IP_REVERTS) await flag(`badip:${ip}`, 86_400);
}

/** This wallet's relayed send landed and paid: it has a past (90 days). */
export const sentFine = (safe: Address) => flag(`good:${safe}`, 90 * 86_400).catch(() => {});
export const hasSentFine = (safe: Address) => flagged(`good:${safe}`).catch(() => false);

/** Gas the relay paid today for sends that failed or didn't pay it, in US cents, per chain. Never throws. */
const day = () => new Date().toISOString().slice(0, 10);
export async function lost(chainId: number, cents: number) {
  try {
    const k = `${P}loss:${chainId}:${day()}`;
    await kv(["SET", k, 0, "EX", 2 * 86_400, "NX"]);
    await kv(["INCRBY", k, Math.max(1, Math.ceil(cents))]);
  } catch {}
}
/** A day's losses on one chain before swaps and sites' calls are kept to wallets that have sent before. */
export const LOSS_CAP_CENTS = Number(process.env.RELAY_LOSS_CAP_USD || 50) * 100;
export const overLoss = (chainId: number) =>
  kv(["GET", `${P}loss:${chainId}:${day()}`]).then(v => Number(v || 0) >= LOSS_CAP_CENTS, () => false);

/**
 * One send in flight per wallet: a second request for it waits its turn, up to `waitMs`. Six copies of one signed
 * tx sent at once all passed the estimate (none had landed yet), and the relay paid for five reverts (audit IW-10).
 * The caller gives the turn back (forget) when its tx has landed or was never sent; it lapses by itself in 90 s.
 */
export async function takeTurn(key: string, waitMs = 8_000) {
  for (let i = 0; i <= waitMs / 400; i++) {
    if (await once(key, 90)) return;
    await new Promise(r => setTimeout(r, 400));
  }
  throw new RelayRefused("This wallet's last send is still on its way. Try again in a moment.", 409);
}

/** Delete the lock only if it's still ours (one step on Redis, so nothing can slip between the look and the delete). */
async function unlock(k: string, mine: string) {
  try {
    await kv(["EVAL", "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, k, mine]);
  } catch {
    // no scripts on this store: look, then delete. A lock left held would stall every send on the chain for 20 s.
    if ((await kv(["GET", k])) === mine) await kv(["DEL", k]);
  }
}

/** A per-chain lock around nonce pick + broadcast. */
export const withChainLock = <T>(chainId: number, fn: () => Promise<T>, waitMs?: number) => withLock(`lock:${chainId}`, fn, waitMs);

/** How long a key's last nonce is remembered, in seconds. */
export const NONCE_MEMORY = 10;
/** The node's pending count, or one past our own last send when the node is behind it. */
export const pickNonce = (pending: number, last: number | null) => (last !== null && last + 1 > pending ? last + 1 : pending);

/**
 * One relayer send: its turn on the chain (the lock), a nonce, the broadcast.
 * A load-balanced RPC can lag our own last send and count that send's nonce as free: the node then refuses the next
 * tx, or (fees up 10%) swaps it for the one before, which never lands. So the last nonce is remembered, but for 10 s
 * only: lag is a block or two. Remembered for long, a tx the network dropped leaves a gap, and every later send
 * on that chain waits behind it. After 10 s the next send takes the node's count, which fills the gap.
 * `count` and `send` come from the caller (its clients); a failed send is not remembered.
 * `line`: another key's own line on that chain (drops' key), so it doesn't wait behind the relay's sends.
 */
export function relaySend(chainId: number, who: Address, count: () => Promise<number>, send: (nonce: number) => Promise<Hex>, waitMs?: number, line?: string): Promise<Hex> {
  return withLock(
    line ? `lock:${chainId}:${line}` : `lock:${chainId}`,
    async () => {
      const k = `${P}nonce:${chainId}:${who.toLowerCase()}`;
      const [pending, last] = await Promise.all([
        // nothing was sent: say so in a way the caller knows is safe to retry
        count().catch(() => {
          throw new RelayRefused("The relay is busy. Try again.", 503);
        }),
        kv(["GET", k]).catch(() => null),
      ]);
      const nonce = pickNonce(pending, last === null ? null : Number(last));
      const hash = await send(nonce);
      // it's sent: a failed write here must not throw (the caller would think it didn't go out)
      await kv(["SET", k, nonce, "EX", NONCE_MEMORY]).catch(() => {});
      return hash;
    },
    waitMs,
  );
}

/** One holder at a time (another key's nonce: a drop's pot). Gives up after `waitMs`. */
export async function withLock<T>(key: string, fn: () => Promise<T>, waitMs = 10_000): Promise<T> {
  // the holder's own mark: a holder that ran past the lock's 20 s must not delete the next holder's lock on its way out
  const mine = crypto.randomUUID();
  for (let i = 0; i < waitMs / 250; i++) {
    if ((await kv(["SET", P + key, mine, "NX", "EX", 20])) === "OK") {
      try {
        return await fn();
      } finally {
        await unlock(P + key, mine).catch(() => {});
      }
    }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new RelayRefused("The relay is busy. Try again.", 503);
}

const TRANSFER = "0xa9059cbb";

const RECOVERY = RECOVERY_MODULES.map(a => a.toLowerCase());
const sel = (d: Hex) => (size(d) >= 4 ? slice(d, 0, 4) : "0x");
/** Safe owner/module functions, Candide guardian/recovery functions, Roles admin: the wallet's own changes. */
const SAFE_SELF = new Set([
  "0xe318b52b", // swapOwner
  "0x0d582f13", // addOwnerWithThreshold
  "0xf8dc5dd9", // removeOwner
  "0x694e80c3", // changeThreshold
  "0x610b5925", // enableModule
  "0xe009cfde", // disableModule
  "0x12fb68e0", // checkNSignatures: a view. The post-quantum upgrade asks the wallet to check its new owner can sign (pq/upgrade.ts)
]);

/**
 * Every call in a relayed batch must be one of the shapes Instant Wallet makes (review 2: anything that can run
 * attacker code could pass the estimate and revert on chain). The owners still sign every one of them.
 */
export async function checkCalls(
  safe: Address,
  calls: Call[],
  plainRecipient: (a: Address) => Promise<boolean | "7702">,
  allowDapp = false,
  chainId?: number,
): Promise<{ swap: boolean; dapp: boolean; risky: boolean }> {
  const roles = rolesAddress(safe).toLowerCase();
  let swap = false;
  let dapp = false;
  // runs code the relay didn't pick (audit IW-9): a "transfer" to a token we don't list (any contract can have that
  // function), ETH to a 7702 account (its delegate runs on receive). Allowed, but kept to wallets with a past once
  // the day's losses hit the cap, like swaps and sites' calls
  let risky = false;
  try {
    swap = checkSwap(safe, calls);
  } catch (e: any) {
    throw new RelayRefused(`The relay won't send this swap: ${e.message}.`, 400);
  }
  for (const c of calls) {
    const to = c.to.toLowerCase();
    const s = sel(c.data);
    if (to === safe.toLowerCase() && c.value === 0n && SAFE_SELF.has(s)) continue;
    // standing orders (lib/safe/repeat.ts): only these exact handler changes, never any other handler
    if (chainId !== undefined && repeatCall(chainId, safe, c)) continue;
    if (RECOVERY.includes(to) && c.value === 0n) continue; // Candide: guardians, cancel
    if (to === roles && c.value === 0n) continue; // Roles admin (only the Safe, its owner, may call it)
    if (to === PASSKEY_FACTORY.toLowerCase() && c.value === 0n && s === "0x0d2f0489") continue; // createSigner
    if (
      to === MODULE_FACTORY.toLowerCase() &&
      c.value === 0n &&
      s === "0xf1ab873c" && // deployModule(ROLES_MASTERCOPY, …)
      slice(c.data, 16, 36).toLowerCase() === ROLES_MASTERCOPY.toLowerCase()
    )
      continue;
    if (c.data === "0x") {
      const p = await plainRecipient(c.to); // ETH to an account, a 7702 account, or a Safe
      if (p) {
        if (p === "7702") risky = true;
        continue;
      }
    }
    if (c.value === 0n && size(c.data) === 68 && s === TRANSFER) {
      if (!LISTED.has(to)) risky = true;
      continue; // an ERC-20 transfer
    }
    if (isSwapTarget(c.to) || approvesRouter(c)) continue; // a swap: checked above (receiver, approvals)
    // a site's call (WalletConnect), owner-signed: anything but the wallet's own guts (its guard, fallback, modules)
    if (allowDapp && to !== safe.toLowerCase() && to !== roles && !RECOVERY.includes(to)) {
      dapp = true;
      continue;
    }
    throw new RelayRefused(
      c.data === "0x"
        ? "The relay doesn't send ETH to contracts. Send this one from a wallet that pays its own gas."
        : "The relay only sends transfers and wallet changes. Send this one from a wallet that pays its own gas.",
      400,
    );
  }
  return { swap, dapp, risky };
}
/** Tokens the wallet lists on any chain: their transfer() is the token's own. */
const LISTED = new Set(Object.values(POPULAR).flatMap(ts => ts.map(t => t.address.toLowerCase())));

/** Runtime code hashes of SafeProxy 1.3.0 and 1.5.0, and the singletons a real Safe points at. */
const SAFE_PROXY_CODE = new Set([
  "0xb89c1b3bdf2cf8827818646bce9a8f6e372885f8c55e5c07acbd307cb133b000", // 1.3.0 (dao.buidlguidl.eth)
  // 1.4.1 (a Safe made at wedgie.dev or app.safe.global): the proxy's own code, hashed here
  keccak256(
    "0x608060405273ffffffffffffffffffffffffffffffffffffffff600054167fa619486e0000000000000000000000000000000000000000000000000000000060003514156050578060005260206000f35b3660008037600080366000845af43d6000803e60008114156070573d6000fd5b3d6000f3fea264697066735822122003d1488ee65e08fa41e58e888a9865554c535f2c77126a82cb4c0f917f31441364736f6c63430007060033",
  ),
  "0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f", // 1.5.0
]);
const SAFE_SINGLETONS = new Set(
  [
    "0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552",
    "0x3E5c63644E683549055b9Be8653de26E0B4CD36E",
    "0x69f4D1788e39c87893C980c06EdF4b7f686e2938",
    "0xfb1bffC9d739B8D520DaF37dF666da4C687191EA",
    "0x41675C099F32341bf84BFc5382aF534df5C7461a",
    "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762",
    "0xFf51A5898e281Db6DfC7855790607438dF2ca44b",
    "0xEdd160fEBBD92E350D4D398fb636302fccd67C7e",
  ].map(a => a.toLowerCase()),
);

/**
 * Is this deployed code a Safe: a proxy we know, pointing at a singleton we know? Then execTransaction is Safe's own
 * code: it runs the signed batch or reverts. Any other contract named as "the wallet" can answer true to the relay's
 * call and pay nothing (audit IW-1: a fallback that returns true had its gas paid, with no fee and no ban).
 */
export async function isSafe(code: Hex | undefined, getSlot0: () => Promise<Hex | undefined>): Promise<boolean> {
  if (!code || code === "0x" || !SAFE_PROXY_CODE.has(keccak256(code))) return false;
  const slot = await getSlot0();
  return !!slot && SAFE_SINGLETONS.has(("0x" + slot.slice(-40)).toLowerCase());
}

/** Can the relay send ETH here without running someone's arbitrary code? */
export function plainRecipientCheck(getCode: (a: Address) => Promise<Hex | undefined>, getSlot0: (a: Address) => Promise<Hex | undefined>) {
  return async (a: Address): Promise<boolean | "7702"> => {
    const code = await getCode(a);
    if (!code || code === "0x") return true;
    if (code.startsWith("0xef0100") && size(code) === 23) return "7702"; // EIP-7702: an EOA with delegated code
    return isSafe(code, () => getSlot0(a));
  };
}

export type { Hex };
