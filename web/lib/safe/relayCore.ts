import "server-only";
import { type Address, type Hex, createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { chainById } from "@/lib/chains";
import { upstreamRpc } from "@/lib/rpcServer";
import { nodeTransport } from "@/lib/torServer";
import { GAS_BUDGET, GAS_TYPICAL, type Quote, type SendKind } from "@/lib/safe/fee";
import { RELAY } from "@/lib/safe/describe";
import { indexerChains } from "@/lib/indexer";
import { type PQMode, pqBytes, pqGas, pqUp } from "@/lib/pq";
import { l1FeeOf } from "@/lib/safe/l1fee";
import { LEAN_VERIFIER } from "@/lib/safe/pq/lean";

/** The relay's key, chains, and fee quote: shared by /api/safe/relay and drops (lib/drops.ts). */

const NO_RELAY = "No relay here";
export function relayer() {
  const pk = process.env.RELAYER_PRIVATE_KEY as Hex | undefined;
  if (!pk) throw new Error(`${NO_RELAY}: make yours in Settings → Your relay.`);
  const a = privateKeyToAccount(pk);
  // the wallet (and the wedgie's fee rule) reads a payment to RELAY as the fee. A key for another address would
  // make every fee read as a plain send: stop here, not after people sign. (A fork or a test runs its own key.)
  if (process.env.VERCEL && a.address.toLowerCase() !== RELAY) throw new Error("relay key doesn't match the fee address");
  return a;
}

/**
 * Drops' own key (DROP_RELAYER_PRIVATE_KEY), or null. With it, USDC drop claims go out from this address in their
 * own line, so a crowd claiming doesn't slow the wallet's sends. Unset, or out of gas on a chain: the relay's key.
 */
export function dropRelayer() {
  const pk = process.env.DROP_RELAYER_PRIVATE_KEY as Hex | undefined;
  return pk ? privateKeyToAccount(pk) : null;
}

/** `node`: Settings → Your node, sent by the page on a copy on your own computer (nodeOf); a .onion goes over Tor. */
export function clients(chainId: number, node?: string) {
  const info = chainById(chainId);
  const url = info && (node || upstreamRpc(chainId));
  if (!info || !url) throw new Error("chain not enabled");
  const transport = node ? nodeTransport(node) : http(url);
  return {
    info,
    pc: createPublicClient({ chain: info.chain, transport }),
    wc: createWalletClient({ chain: info.chain, transport, account: relayer() }),
  };
}

export const L1_ALLOWANCE = 200_000_000_000n; // 0.0000002 ETH

// Ethereum: the RPC suggests a 0 tip when blocks aren't full, and a 0-tip tx can sit for minutes (10-10: 3 min for a
// swap). Pay at least ~the median tip so it lands in the next block or two.
const TIP_FLOOR: Record<number, bigint> = { 1: 100_000_000n }; // 0.1 gwei
export const tipFloor = (chainId: number) => TIP_FLOOR[chainId] ?? 0n;

const prices = new Map<string, { v: number; at: number }>();
const STALE_OK = 10 * 60_000;
/** The chain's native coin in dollars (ETH, POL, BNB, …): your own indexer where it reads the network (a copy on your
 * own computer: the price from the chain, through your node; 11-30, the review screen of a send said "No external
 * traffic: api.coinbase.com" and had no fee), else Coinbase for ETH as before, Alchemy's prices for the rest. */
export async function nativeUsd(chainId: number): Promise<number> {
  const info = chainById(chainId)!;
  if (info.nativeIsUsdc) return 1;
  const sym = info.native.symbol.toUpperCase();
  const hit = prices.get(sym);
  if (hit && Date.now() - hit.at < 60_000) return hit.v;
  try {
    let v: number;
    const opts = { cache: "no-store" as const, signal: AbortSignal.timeout(4000) };
    const own = (await indexerChains()).has(chainId)
      ? Number((await fetch(`${process.env.INDEXER_URL}/prices?chain=${chainId}`, opts).then(r => (r.ok ? r.json() : null)).catch(() => null))?.eth)
      : 0;
    if (own > 0) v = own;
    else if (sym === "ETH") {
      const j = await fetch("https://api.coinbase.com/v2/prices/ETH-USD/spot", opts).then(r => r.json());
      v = Number(j?.data?.amount);
      if (!(v > 100)) throw new Error("no ETH price");
    } else {
      const j = await fetch(`https://api.g.alchemy.com/prices/v1/${process.env.ALCHEMY_API_KEY}/tokens/by-symbol?symbols=${sym}`, opts).then(r => r.json());
      v = Number(j?.data?.[0]?.prices?.find((p: any) => p.currency === "usd")?.value);
      if (!(v > 0)) throw new Error(`no ${sym} price`);
    }
    prices.set(sym, { v, at: Date.now() });
    return v;
  } catch (e) {
    // the price feed blipped: the last price, up to 10 minutes old, beats failing every quote and send
    // (the fee already has a 1.5x margin)
    if (hit && Date.now() - hit.at < STALE_OK) return hit.v;
    throw e;
  }
}

/**
 * The relay must hold enough of the network's coin to send this, or the answer is words that say so. Asked with the
 * quote, before anyone signs (11-19: a local copy's relay was empty, and after two signatures the node's own words
 * came back: "gas required exceeds allowance (0)"). Twice the fee: a send's max fee is about 2x the gas price.
 */
export type RelayShortInfo = { chainId: number; address: string | null; have?: string; need?: string; usd?: number };
/** The relay can't pay. `relay` is what a copy on your own computer draws its Fund your relay sheet from. */
export class RelayShort extends Error {
  relay: RelayShortInfo;
  constructor(message: string, relay: RelayShortInfo) {
    super(message);
    this.relay = relay;
  }
}
/** The one way to say the relay can't pay: it has `have` of the network's coin and needs `need` to send this. */
export function relayShort(chainId: number, relay: string, have: bigint, need: bigint, usd: number) {
  const info = chainById(chainId)!;
  const coin = info.native.symbol;
  return new RelayShort(
    process.env.VERCEL
      ? `The relay is out of ${coin} on ${info.name}. Execute from your wallet.`
      : `Your relay ${have === 0n ? "has no" : "is low on"} ${coin} on ${info.name}. Send some to ${relay}.`,
    { chainId, address: relay, have: have.toString(), need: need.toString(), usd },
  );
}
export async function relayFunded(chainId: number, q: Quote, node?: string) {
  const bal = await clients(chainId, node).pc.getBalance({ address: q.relayer });
  const need = BigInt(q.feeEth) * 2n;
  if (bal < need) throw relayShort(chainId, q.relayer, bal, need, q.ethUsd);
}
/** For a copy on your own computer: why its relay can't send (empty, or not made yet), or undefined. */
export const relayShortOf = (e: unknown, chainId: number): RelayShortInfo | undefined =>
  e instanceof RelayShort ? e.relay : !process.env.RELAYER_PRIVATE_KEY && String((e as any)?.message).startsWith(NO_RELAY) ? { chainId, address: null } : undefined;

/** The newest leanSPHINCS verifier is on this network. Asked only for an upgrade ("up"), and a yes is kept: code
 * doesn't go away. We put every build on every network before the app offers it (tools/pq-out-check.mts; Austin
 * 12-12: "NOT put the costs on the first user"). Can't tell, or one is missing: no, and the relay's own gas limit
 * covers putting it out. The fee never does (quote below). */
const hasVerifier = new Set<number>();
export async function verifierOut(pc: { getCode: (a: { address: Address }) => Promise<Hex | undefined> }, chainId: number): Promise<boolean> {
  if (hasVerifier.has(chainId)) return true;
  const code = await pc.getCode({ address: LEAN_VERIFIER }).catch(() => undefined);
  if (!code || code === "0x") return false;
  hasVerifier.add(chainId);
  return true;
}

/** `pq`: a send with the post-quantum key (lib/pq.ts PQMode): the leanSPHINCS check's gas and its bytes on top. */
export async function quote(chainId: number, kind: SendKind, extra = 0n, node?: string, pq: PQMode = ""): Promise<Quote> {
  const { pc } = clients(chainId, node);
  const gasPrice = (await pc.getGasPrice()) + tipFloor(chainId); // what a tx pays now (base fee + tip), not the 2× max fee cap
  const usd = await nativeUsd(chainId);
  // typical gas × 1.5, + the L1 data fee on an L2 (~$0.0002 on Base today; this allows ~2.5×). The shared verifier
  // is never in a fee: it is ours to put out (verifierOut above)
  const gas = GAS_TYPICAL[kind] + (extra > 0n ? (extra < GAS_BUDGET[kind] ? extra : GAS_BUDGET[kind]) : 0n) + pqGas(pq);
  // its signature is 6 KB that doesn't compress: on an OP-stack network that is far over the flat allowance
  const pqL1 = pq ? ((await l1FeeOf(pc, chainId, pqBytes(pq))) ?? 0n) : 0n;
  const feeEth = (gas * gasPrice * 15n) / 10n + (chainId === 1 ? 0n : L1_ALLOWANCE) + (pqL1 * 15n) / 10n;
  const feeUsdc = BigInt(Math.ceil((Number(feeEth) / 1e18) * usd * 1e6));
  return {
    chainId,
    relayer: relayer().address,
    kind,
    gasPrice: gasPrice.toString(),
    ethUsd: usd,
    feeEth: feeEth.toString(),
    feeUsdc: feeUsdc.toString(),
    until: Date.now() + 5 * 60_000,
    ...(pq ? { pq } : {}),
  };
}

