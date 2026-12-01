/**
 * What your own node knows about a transaction on its way (Austin 11-30): is it in the mempool, will it make the next
 * block, how long until that block. Only where reads go to your node (Settings → Your node, or No external traffic)
 * and the network has a public mempool and fixed block times. Three reads every 2 s, all to your node.
 */
import { type Hash, formatGwei } from "viem";
import { ownRpc, publicClient } from "./chains";
import { noExt } from "./local";
import { isOnion } from "./tor";

/** Seconds per block, where it is fixed. No rollup: its mempool is the sequencer's, your node never sees it. */
export const SLOT_S: Record<number, number> = { 1: 12, 100: 5 };

/** Is this network's mempool watched? Not over Tor: a read there takes as long as a block. */
export function watchesPool(chainId: number): boolean {
  if (!SLOT_S[chainId]) return false;
  const own = ownRpc(chainId);
  return own ? !isOnion(own) : !!noExt()?.chains.includes(chainId);
}

export type Pool = {
  /** not seen / in the mempool / in a block */
  at: "none" | "pool" | "block";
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

export async function readPool(chainId: number, hash: Hash): Promise<Pool | null> {
  const pc = publicClient(chainId);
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
  return {
    at: "pool",
    blockTime,
    cap: tx.maxFeePerGas ?? tx.gasPrice ?? undefined,
    nextBase: nextBaseFee(latest),
    ...(built ? { inNext: (pending.transactions as string[]).includes(hash), nextCount: pending.transactions.length } : {}),
  };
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
  if (p.at === "none") return "Not in your node's mempool yet.";
  if (p.at === "block") return "In a block. Checking the result…";
  if (p.cap != null && p.nextBase != null && p.cap < p.nextBase) return `In the mempool. Pays ${gwei(p.cap)} gwei, the next block needs ${gwei(p.nextBase)}.`;
  const s = nextBlockIn(chainId, p.blockTime, nowMs);
  if (p.inNext) return `In the mempool. Should make the next block in ${s} s.`;
  if (p.inNext === false) return `In the mempool, behind ${p.nextCount} others. Next block in ${s} s.`;
  return `In the mempool. Next block in ${s} s.`;
}
