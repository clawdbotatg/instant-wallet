/**
 * What the mempool knows about a transaction on its way (Austin 11-30): is it there, will it make the next block, how
 * long until that block. Asked of your own node where there is one (Settings → Your node, or the node a copy on your
 * own computer knows), else of ours. Only networks with a public mempool and fixed block times. Three reads a look,
 * while a send waits: on our site about 20 calls for an Ethereum send (/api/rpc allows 2000 a minute an IP).
 */
import { type Hash, type PublicClient, formatGwei } from "viem";
import { ownRpc, publicClient } from "./chains";
import { isLocal, noExt } from "./local";
import { isOnion } from "./tor";

/** Seconds per block, where it is fixed. No rollup: its mempool is the sequencer's, your node never sees it. */
export const SLOT_S: Record<number, number> = { 1: 12, 100: 5 };

/** Is this network's mempool watched? Not over Tor: a read there takes as long as a block. */
export function watchesPool(chainId: number): boolean {
  if (!SLOT_S[chainId]) return false;
  const own = ownRpc(chainId);
  return !(own && isOnion(own));
}
/** How often: your node every 2 s, ours every 3. */
export const poolEveryMs = (chainId: number) => (ownRpc(chainId) || isLocal() ? 2000 : 3000);

export type Pool = {
  /** not seen / in the mempool / in a block */
  at: "none" | "pool" | "block";
  /** asked of your own node */
  mine?: boolean;
  /** the newest block's time, in seconds */
  blockTime: number;
  /** what the tx pays at most, and what the next block will ask (wei per gas) */
  cap?: bigint;
  nextBase?: bigint;
  /** your node's own next block: is the tx in it, and how many are. undefined: the node builds none */
  inNext?: boolean;
  nextCount?: number;
};

/** The next block's base fee, from the newest block (EIP-1559: up to an eighth up or down, by how full it was). */
export function nextBaseFee(b: { baseFeePerGas?: bigint | null; gasUsed: bigint; gasLimit: bigint }): bigint | undefined {
  const base = b.baseFeePerGas;
  if (base == null || !b.gasLimit) return undefined;
  const target = b.gasLimit / 2n;
  if (!target) return base;
  return base + (base * (b.gasUsed - target)) / target / 8n;
}

/** Asked of one node. */
export async function poolFrom(pc: Pick<PublicClient, "getTransaction" | "getBlock">, hash: Hash): Promise<Pool | null> {
  const [tx, latest, pending] = await Promise.all([
    pc.getTransaction({ hash }).catch(() => null),
    pc.getBlock().catch(() => null),
    pc.getBlock({ blockTag: "pending" }).catch(() => null),
  ]);
  if (!latest) return null;
  const blockTime = Number(latest.timestamp);
  if (!tx) return { at: "none", blockTime };
  if (tx.blockNumber != null) return { at: "block", blockTime };
  // a node that builds no block of its own answers "pending" with the newest one: nothing to learn from that
  const built = pending && pending.number !== latest.number && pending.transactions.length > 0 && pending.hash !== latest.hash;
  const inNext = built ? (pending.transactions as string[]).includes(hash) : undefined;
  // left out of a block with room in it means the node hasn't rebuilt yet, not that others are ahead
  const full = built && pending.gasUsed * 10n >= pending.gasLimit * 9n;
  return {
    at: "pool",
    blockTime,
    cap: tx.maxFeePerGas ?? tx.gasPrice ?? undefined,
    nextBase: nextBaseFee(latest),
    ...(inNext ? { inNext, nextCount: pending!.transactions.length } : inNext === false && full ? { inNext, nextCount: pending!.transactions.length } : {}),
  };
}

/**
 * Your node first: straight from the browser when it's set there (Settings → Your node), or through a copy on your
 * own computer, which asks the node it knows (app/api/local/pool). No node of yours: ours (never with No external
 * traffic on).
 */
export async function readPool(chainId: number, hash: Hash): Promise<Pool | null> {
  const own = !!ownRpc(chainId);
  if (!own && isLocal()) {
    const j = await fetch(`/api/local/pool?chainId=${chainId}&hash=${hash}`, { cache: "no-store" })
      .then(r => r.json())
      .catch(() => null);
    if (j?.at) return { ...j, mine: true, cap: j.cap == null ? undefined : BigInt(j.cap), nextBase: j.nextBase == null ? undefined : BigInt(j.nextBase) };
    if (noExt()) return null;
  }
  const p = await poolFrom(publicClient(chainId) as any, hash);
  return p && { ...p, mine: own };
}

const gwei = (wei: bigint) => {
  const n = Number(formatGwei(wei));
  return n >= 10 ? n.toFixed(0) : n >= 1 ? n.toFixed(1) : String(Number(n.toPrecision(2)));
};

/** Seconds to the next block. A missed block: on to the one after. */
export function nextBlockIn(chainId: number, blockTime: number, nowMs: number): number {
  const slot = SLOT_S[chainId] ?? 12;
  const since = Math.max(0, Math.floor(nowMs / 1000) - blockTime);
  return slot - (since % slot);
}

/** The one line under the bar. */
export function poolWords(chainId: number, p: Pool, nowMs: number): string {
  if (p.at === "none") return p.mine ? "Not in your node's mempool yet." : "Not in the mempool yet.";
  if (p.at === "block") return "In a block. Checking the result…";
  if (p.cap != null && p.nextBase != null && p.cap < p.nextBase) return `In the mempool. Pays ${gwei(p.cap)} gwei, the next block needs ${gwei(p.nextBase)}.`;
  const s = nextBlockIn(chainId, p.blockTime, nowMs);
  if (p.inNext) return `In the mempool. Should make the next block in ${s} s.`;
  if (p.inNext === false) return `In the mempool, behind ${p.nextCount} others. Next block in ${s} s.`;
  return `In the mempool. Next block in ${s} s.`;
}
