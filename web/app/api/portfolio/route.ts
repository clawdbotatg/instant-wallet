import { tooMany } from "@/lib/limit";
import { NextRequest, NextResponse, after } from "next/server";
import { indexerChains } from "@/lib/indexer";
import { noExternal } from "@/lib/noext";
import { Capped } from "@/lib/capped";
import { type Address, createPublicClient, erc20Abi, formatUnits, getAddress, http, isAddress } from "viem";
import { CHAINS as ALL_CHAINS, ETH, chainById } from "@/lib/chains";
import { alchemyNetwork, rpc, mustRpc } from "@/lib/rpcServer";
import type { Asset, Portfolio } from "@/lib/types";
import { POPULAR } from "@/lib/safe/swap";
import { poolUsd } from "@/lib/pool";

/** The well-known tokens per chain (Swap's list), lowercase: read first, so spam can't push them out. */
const known = (chainId: number) => new Set((POPULAR[chainId] ?? []).map(t => t.address.toLowerCase()));
const STABLE = /^(USDC|USDT|DAI|USDBC|USDS|PYUSD)$/i;

export const dynamic = "force-dynamic";

/**
 * `GET /api/portfolio?address=0x…` — the native coin + every ERC-20 with a balance, on every enabled chain, with USD.
 * Alchemy token balances + metadata + Prices API; DexScreener fills the long tail Alchemy has no logo
 * or price for (most small Base tokens). Local: ETH + LOCAL_TOKENS / NEXT_PUBLIC_LOCAL_TOKENS (also on a
 * fork of a real chain when LOCAL_TOKENS_ONLY is set, since Alchemy only sees the real chain). INDEXER_URL: your own
 * indexer (clawdbotatg/iw-indexer) for the networks it reads, from your node.
 */
export async function GET(req: NextRequest) {
  // &only=1,8453: just these networks (the page's 5 s round asks the ones the wallet holds coins on, and all of them
  // every 30 s: one read of all 14 is about 30 Alchemy calls, and every open Home made one every 3 s). The rest
  // come back as `late`: not read, the page keeps their rows.
  const onlyQ = req.nextUrl.searchParams.get("only");
  const only = onlyQ === null ? null : new Set(onlyQ.split(",").map(Number).filter(n => Number.isInteger(n) && n > 0));
  // paid reads, per IP (audit 11-13, IW-6), counted per network read: 20,000 an hour is about 7 open pages on one
  // Wi-Fi (600 reads of everything an hour was less than one page)
  if (await tooMany(req, "portfolio-nets", 20_000, 3600, only ? Math.min(only.size, ALL_CHAINS.length) || 1 : ALL_CHAINS.length)) return Response.json({ error: "Too many. Wait a bit." }, { status: 429 });
  const a = req.nextUrl.searchParams.get("address");
  if (!a || !isAddress(a)) return NextResponse.json({ error: "address required" }, { status: 400 });
  const wallet = getAddress(a);
  // a slow chain shows nothing this round rather than holding up the other thirteen
  // (it keeps running after the reply, so its scan is cached for the next poll; `late` tells the page to keep its last rows)
  const LATE = null;
  const timer = () => new Promise<null>(r => setTimeout(() => r(LATE), 6_000));
  // a chain that failed is late too, never "holds nothing": the page keeps its last rows (an empty answer made every
  // coin there vanish, then come back as money just received)
  // scan=1: the page just did something that can bring a new token (its own tx landed, a pull, back to the tab):
  // a big wallet's full scan runs now, not at its next 5 minutes (EXPECTATIONS #6)
  const scan = req.nextUrl.searchParams.get("scan") === "1";
  // the networks your own indexer (INDEXER_URL, clawdbotatg/iw-indexer) reads come from it; if it fails, Alchemy as before
  const ix = await indexerChains();
  // Settings → No external traffic: only the networks you have a node for
  const shut = noExternal();
  const CHAINS = shut ? ALL_CHAINS.filter(c => shut.nodes[c.id]) : ALL_CHAINS;
  const fromIx = ix.size ? indexerAssets(wallet) : null;
  const one = (id: number) => (ix.has(id) ? fromIx!.then(l => l!.filter(x => x.chainId === id)).catch(() => chainAssets(id, wallet, scan)) : chainAssets(id, wallet, scan));
  const work = CHAINS.map(c => (only && !only.has(c.id) ? Promise.resolve(LATE) : one(c.id).catch((): Asset[] | null => LATE)));
  after(Promise.allSettled(work));
  const perChain = await Promise.all(work.map(w => Promise.race([w, timer()])));
  const late = CHAINS.filter((_, i) => perChain[i] === LATE).map(c => c.id);
  const assets = perChain.flatMap(x => x ?? []);
  await price(assets.filter(x => !ix.has(x.chainId))); // the indexer's prices are from the chain already
  assets.sort((x, y) => (y.usd ?? -1) - (x.usd ?? -1) || Number(y.formatted) - Number(x.formatted));
  const priced = assets.filter(x => x.usd !== null);
  // &top=40: only the 40 biggest rows (the app's home screen widgets draw 5; a big wallet's full list is 400 KB).
  // The total still counts every coin.
  const top = Math.floor(Number(req.nextUrl.searchParams.get("top")));
  const body: Portfolio = {
    totalUsd: priced.length ? priced.reduce((s, x) => s + (x.usd ?? 0), 0) : null,
    assets: top > 0 ? assets.slice(0, top) : assets,
    ...(late.length ? { late } : {}),
  };
  return NextResponse.json(body);
}

// ---- your own indexer (INDEXER_URL): which networks it reads (asked once a minute), and a wallet's coins there
async function indexerAssets(wallet: Address): Promise<Asset[]> {
  const j = await fetch(`${process.env.INDEXER_URL}/portfolio?address=${wallet}`, { signal: AbortSignal.timeout(10_000), cache: "no-store" }).then(r => r.json());
  if (!Array.isArray(j.assets)) throw new Error("indexer: no assets");
  // the same logos as before for the coins we know (the indexer has none)
  return (j.assets as Asset[]).map(x => {
    const info = chainById(x.chainId);
    const a = x.asset.toLowerCase();
    const logo = x.asset === ETH ? info?.native.logo : a === info?.usdc?.toLowerCase() ? "/tokens/usdc.png" : POPULAR[x.chainId]?.find(t => t.address.toLowerCase() === a)?.logo;
    return { ...x, asset: getAddress(x.asset), ...(logo ? { logo } : {}) };
  });
}

type Meta = { decimals: number | null; logo: string | null; name: string | null; symbol: string | null };
const metaCache = new Capped<string, Meta>(20_000);

function row(chainId: number, asset: Address, symbol: string, name: string, decimals: number, balance: bigint, logo?: string): Asset {
  return {
    chainId,
    asset,
    symbol,
    name,
    decimals,
    balance: balance.toString(),
    formatted: formatUnits(balance, decimals),
    price: null,
    usd: null,
    logo,
  };
}

async function chainAssets(chainId: number, wallet: Address, scan = false): Promise<Asset[]> {
  const client = createPublicClient({ chain: chainById(chainId)!.chain, transport: http(mustRpc(chainId)) });
  const info = chainById(chainId)!;
  const eth = await client.getBalance({ address: wallet });
  // Arc's native balance is its USDC token's balance again: list it once, as the token
  const out: Asset[] = info.nativeIsUsdc ? [] : [row(chainId, ETH, info.native.symbol, info.native.name, 18, eth, info.native.logo)];
  if (!alchemyNetwork(chainId) || process.env.LOCAL_TOKENS_ONLY) {
    const local = (process.env.LOCAL_TOKENS || process.env.NEXT_PUBLIC_LOCAL_TOKENS || "").split(",").filter(x => isAddress(x)) as Address[];
    for (const t of local) {
      const [bal, symbol, decimals] = await Promise.all([
        client.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }),
        client.readContract({ address: t, abi: erc20Abi, functionName: "symbol" }),
        client.readContract({ address: t, abi: erc20Abi, functionName: "decimals" }),
      ]);
      out.push(row(chainId, getAddress(t), symbol, symbol, decimals, bal));
    }
    return out;
  }
  const held = await heldTokens(chainId, wallet, scan);
  // 25 at a time: a thousand at once gets rate-limited. A failed read isn't cached (it would hide a real coin for good).
  const metas = await pool(held, 25, async t => {
    const k = `${chainId}:${t.address}`;
    const hit = metaCache.get(k);
    if (hit) return hit;
    const m = await rpc<Meta>(chainId, "alchemy_getTokenMetadata", [t.address]).catch(() => null);
    if (m) metaCache.set(k, m);
    return m ?? { decimals: null, logo: null, name: null, symbol: null };
  });
  const dex = await dexscreener(chainId, held.filter((_, i) => !metas[i].logo).map(t => t.address));
  held.forEach((t, i) => {
    const m = metas[i];
    if (!m.symbol || m.decimals === null) return; // unreadable, usually spam
    out.push(row(chainId, t.address, m.symbol, m.name ?? m.symbol, m.decimals, t.balance, m.logo ?? dex.get(t.address.toLowerCase())?.image));
  });
  return out;
}

/** `fn` over `items`, at most `n` at once, results in order. */
async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

const SCAN_MS = 5 * 60_000;
const scans = new Capped<string, { at: number; tokens: Address[]; busy?: boolean }>(5_000);

/** Every ERC-20 the wallet holds: all of Alchemy's pages (100 each). */
async function fullScan(chainId: number, wallet: Address) {
  const all: { contractAddress: Address; tokenBalance: string | null }[] = [];
  let pageKey: string | undefined;
  let pages = 0;
  for (; pages < 30; pages++) {
    const tb = await rpc<{ tokenBalances: typeof all; pageKey?: string }>(chainId, "alchemy_getTokenBalances", [wallet, "erc20", ...(pageKey ? [{ pageKey }] : [])]);
    all.push(...tb.tokenBalances);
    if (!(pageKey = tb.pageKey)) break;
  }
  const held = all.map(t => ({ address: getAddress(t.contractAddress), balance: t.tokenBalance ? BigInt(t.tokenBalance) : 0n })).filter(t => t.balance > 0n);
  // a one-page wallet (nearly everyone) just scans again on every poll; a big one is cached
  if (pages > 0) scans.set(`${chainId}:${wallet}`, { at: Date.now(), tokens: held.map(t => t.address) });
  return held;
}

/**
 * The wallet's tokens with a balance, all of them: any cap cuts real coins once spam outnumbers it (atg.eth's FOLD was
 * #157 of 278 on Ethereum; it holds 1,061 on Base). A wallet with more than one page is scanned in full every 5 min
 * (15 pages = 7 s), and when the page asks (`asked`: something just happened that can bring a new token); polls in between re-read just those tokens + the well-known ones, 100 per call, in parallel.
 */
const SCAN_ASKED_MS = 15_000; // asked for (scan=1): at most this often, so a page can't make it scan on every poll
async function heldTokens(chainId: number, wallet: Address, asked = false): Promise<{ address: Address; balance: bigint }[]> {
  const s = scans.get(`${chainId}:${wallet}`);
  if (!s) return fullScan(chainId, wallet);
  if (Date.now() - s.at > (asked ? SCAN_ASKED_MS : SCAN_MS) && !s.busy) {
    s.busy = true;
    after(fullScan(chainId, wallet).catch(() => void (s.busy = false)));
  }
  const list = [...new Set([...s.tokens, ...[...known(chainId)].filter(a => a !== ETH.toLowerCase()).map(a => getAddress(a))])];
  const chunks = Array.from({ length: Math.ceil(list.length / 100) }, (_, i) => list.slice(i * 100, i * 100 + 100));
  const res = await Promise.all(chunks.map(c => rpc<{ tokenBalances: { contractAddress: Address; tokenBalance: string | null }[] }>(chainId, "alchemy_getTokenBalances", [wallet, c])));
  return res
    .flatMap(r => r.tokenBalances)
    .map(t => ({ address: getAddress(t.contractAddress), balance: t.tokenBalance ? BigInt(t.tokenBalance) : 0n }))
    .filter(t => t.balance > 0n);
}

const PRICE_MS = 60_000;
const NO_PRICE_MS = 30 * 60_000; // spam has no price; don't ask again every minute
const priceCache = new Capped<string, { at: number; v: number | null }>(20_000);

async function price(assets: Asset[]) {
  const key = process.env.ALCHEMY_API_KEY;
  const todo: Asset[] = [];
  for (const a of assets) {
    // $1 only for the real USDC: on BNB or Polygon anyone can mint a token called USDT
    // (by address: any token can call itself USDT, and one priced at $1 made a wallet worth $55B)
    if (a.asset.toLowerCase() === chainById(a.chainId)?.usdc?.toLowerCase() || (STABLE.test(a.symbol) && known(a.chainId).has(a.asset.toLowerCase()))) a.price = 1;
    else {
      const hit = priceCache.get(`${a.chainId}:${a.asset}`);
      if (hit && Date.now() - hit.at < (hit.v === null ? NO_PRICE_MS : PRICE_MS)) a.price = hit.v;
      else todo.push(a);
    }
  }
  if (key && todo.length) {
    try {
      // native coins by symbol (ETH, POL, BNB, …)
      const syms = [...new Set(todo.filter(a => a.asset === ETH).map(a => a.symbol))];
      const nativeP = new Map<string, number>(); // asked now; not answered: the last one stands for 10 minutes
      if (syms.length) {
        const j = await fetch(`https://api.g.alchemy.com/prices/v1/${key}/tokens/by-symbol?${syms.map(s => `symbols=${s}`).join("&")}`, { cache: "no-store", signal: AbortSignal.timeout(4_000) })
          .then(r => r.json())
          .catch(() => null); // late or down: the tokens still get their prices
        for (const d of j?.data ?? []) {
          const v = Number(d?.prices?.find((p: any) => p.currency === "usd")?.value);
          if (Number.isFinite(v)) nativeP.set(String(d.symbol).toUpperCase(), v);
        }
      }
      // Alchemy takes 25 per request
      const toks = todo.filter(a => a.asset !== ETH && alchemyNetwork(a.chainId));
      const byAddr = new Map<string, number>();
      const answered = new Set<string>(); // a failed request isn't "no price": don't cache it
      await pool(
        Array.from({ length: Math.ceil(toks.length / 25) }, (_, i) => i),
        5,
        async i => {
          const j = await fetch(`https://api.g.alchemy.com/prices/v1/${key}/tokens/by-address`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ addresses: toks.slice(i * 25, i * 25 + 25).map(a => ({ network: alchemyNetwork(a.chainId), address: a.asset })) }),
            cache: "no-store",
            signal: AbortSignal.timeout(4_000),
          })
            .then(r => r.json())
            .catch(() => null);
          for (const d of j?.data ?? []) {
            answered.add(`${d.network}:${String(d.address).toLowerCase()}`);
            const v = Number(d?.prices?.find((p: any) => p.currency === "usd")?.value);
            if (Number.isFinite(v)) byAddr.set(`${d.network}:${String(d.address).toLowerCase()}`, v);
          }
        },
      );
      for (const a of todo) {
        const k = `${alchemyNetwork(a.chainId)}:${a.asset.toLowerCase()}`;
        const v = a.asset === ETH ? nativeP.get(a.symbol.toUpperCase()) ?? null : byAddr.get(k) ?? null;
        if (v === null && a.asset === ETH) {
          const was = priceCache.get(`${a.chainId}:${a.asset}`);
          a.price = was && Date.now() - was.at < 10 * 60_000 ? was.v : null;
          continue;
        }
        a.price = v;
        if (v !== null || answered.has(k)) priceCache.set(`${a.chainId}:${a.asset}`, { at: Date.now(), v });
      }
    } catch {
      // no prices this round
    }
  }
  // long tail: DexScreener's most liquid pair
  const missing = assets.filter(a => a.price === null && a.asset !== ETH && alchemyNetwork(a.chainId));
  await Promise.all(
    [...new Set(missing.map(a => a.chainId))].map(async chainId => {
      const dex = await dexscreener(chainId, missing.filter(a => a.chainId === chainId).map(a => a.asset));
      for (const a of missing.filter(x => x.chainId === chainId)) {
        const v = dex.get(a.asset.toLowerCase())?.priceUsd ?? null;
        a.price = v;
        // "no price" is Alchemy's to say (above): kept from here, a poll a minute renewed it for good
        if (v !== null) priceCache.set(`${a.chainId}:${a.asset}`, { at: Date.now(), v });
      }
    }),
  );
  await twinCheck(assets);
  await secondOpinion(assets);
  for (const a of assets) a.usd = a.price === null ? null : Number(a.formatted) * a.price;
}

/** DefiLlama's name for each chain (its prices come from its own reading of the pools, not Alchemy's or DexScreener's). */
const LLAMA: Record<number, string> = { 1: "ethereum", 8453: "base", 42161: "arbitrum", 10: "optimism", 137: "polygon", 56: "bsc", 43114: "avax", 100: "xdai", 42220: "celo", 146: "sonic", 999: "hyperliquid", 9745: "plasma" };
const CHECK_USD = 20; // a row worth less can't make the total lie by much
const llamaCache = new Capped<string, { at: number; v: number | null }>(5_000);

/**
 * Any token row worth $20 or more gets a second opinion (DefiLlama). Ours more than twice theirs: theirs it is.
 * Only ever down: a wallet that looks too poor for a minute is a far smaller lie than one that looks rich.
 * They have no price for it (or we can't reach them): ours stays.
 */
async function secondOpinion(assets: Asset[]) {
  const id = (a: Asset) => `${LLAMA[a.chainId]}:${a.asset}`;
  const big = assets.filter(a => a.asset !== ETH && LLAMA[a.chainId] && a.price !== null && Number(a.formatted) * a.price >= CHECK_USD);
  const need = [...new Set(big.map(id))].filter(k => {
    const hit = llamaCache.get(k);
    return !(hit && Date.now() - hit.at < PRICE_MS);
  });
  for (let i = 0; i < need.length; i += 50) {
    const batch = need.slice(i, i + 50);
    const j = await fetch(`https://coins.llama.fi/prices/current/${batch.join(",")}`, { cache: "no-store", signal: AbortSignal.timeout(3_000) })
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null);
    if (!j?.coins) continue; // failed: not "no price", so nothing cached
    const got = new Map(Object.entries(j.coins as Record<string, { price?: number; confidence?: number; timestamp?: number }>).map(([k, v]) => [k.toLowerCase(), v]));
    for (const k of batch) {
      const c = got.get(k.toLowerCase());
      // a guess they aren't sure of, or a day-old one, is no second opinion
      const ok = c && Number.isFinite(c.price) && c.price! > 0 && (c.confidence ?? 0) >= 0.8 && Date.now() / 1000 - (c.timestamp ?? 0) < 86_400;
      llamaCache.set(k, { at: Date.now(), v: ok ? c.price! : null });
    }
  }
  for (const a of big) {
    const v = llamaCache.get(id(a))?.v;
    if (v && a.price! > v * 2) a.price = v;
  }
}

/** A well-known token's twin on Ethereum (same symbol in Swap's list there), by `chainId:address` lowercase. */
const TWIN = new Map<string, Address>();
for (const [id, list] of Object.entries(POPULAR)) {
  if (Number(id) === 1) continue;
  for (const t of list) {
    const m = (POPULAR[1] ?? []).find(x => x.symbol === t.symbol && x.address !== ETH);
    if (m && t.address !== ETH) TWIN.set(`${id}:${t.address.toLowerCase()}`, getAddress(m.address));
  }
}

/**
 * A well-known token on another chain costs what it costs on Ethereum. One bad pool on Base had Alchemy AND DexScreener
 * both saying wstETH was $133M (0.0008 of it showed as $106,374). More than 20% off Ethereum's price: Ethereum's it is.
 */
async function twinCheck(assets: Asset[]) {
  const key = process.env.ALCHEMY_API_KEY;
  const mine = assets.filter(a => TWIN.has(`${a.chainId}:${a.asset.toLowerCase()}`));
  if (!key || !mine.length) return;
  const twins = [...new Set(mine.map(a => TWIN.get(`${a.chainId}:${a.asset.toLowerCase()}`)!))];
  const need = twins.filter(t => {
    const hit = priceCache.get(`1:${t}`);
    return !(hit && hit.v !== null && Date.now() - hit.at < PRICE_MS);
  });
  if (need.length) {
    const j = await fetch(`https://api.g.alchemy.com/prices/v1/${key}/tokens/by-address`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ addresses: need.slice(0, 25).map(address => ({ network: alchemyNetwork(1), address })) }),
      cache: "no-store",
      signal: AbortSignal.timeout(4_000),
    })
      .then(r => r.json())
      .catch(() => null);
    for (const d of j?.data ?? []) {
      const v = Number(d?.prices?.find((p: any) => p.currency === "usd")?.value);
      if (Number.isFinite(v) && v > 0) priceCache.set(`1:${getAddress(d.address)}`, { at: Date.now(), v });
    }
  }
  for (const a of mine) {
    const hit = priceCache.get(`1:${TWIN.get(`${a.chainId}:${a.asset.toLowerCase()}`)}`);
    // an old Ethereum price is still far better than one that's off by thousands of times
    if (!hit?.v) continue;
    if (a.price === null || Math.abs(a.price - hit.v) / hit.v > 0.2) a.price = hit.v;
  }
}

const DEX_MS = 5 * 60_000;
const dexCache = new Capped<string, { at: number; v: { image?: string; priceUsd: number | null } | null }>(20_000);

/** DexScreener token info (logo + USD price of the most liquid pair), 30 tokens per request, cached 5 min. */
async function dexscreener(chainId: number, tokens: Address[]): Promise<Map<string, { image?: string; priceUsd: number | null }>> {
  const out = new Map<string, { image?: string; priceUsd: number | null }>();
  const slug = chainById(chainId)?.dex;
  if (!slug) return out;
  const todo: string[] = [];
  for (const t of tokens.map(x => x.toLowerCase())) {
    const hit = dexCache.get(`${chainId}:${t}`);
    if (hit && Date.now() - hit.at < (hit.v ? DEX_MS : NO_PRICE_MS)) {
      if (hit.v) out.set(t, hit.v);
    } else todo.push(t);
  }
  const batches = Array.from({ length: Math.ceil(todo.length / 30) }, (_, i) => todo.slice(i * 30, i * 30 + 30));
  await Promise.all(batches.map(async batch => {
    const pairs: any[] | null = await fetch(`https://api.dexscreener.com/tokens/v1/${slug}/${batch.join(",")}`, { cache: "no-store", signal: AbortSignal.timeout(4_000) })
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null);
    if (!pairs) return; // failed: not "no pair", so nothing cached
    for (const t of batch) {
      const mine = (Array.isArray(pairs) ? pairs : [])
        .filter(p => String(p?.baseToken?.address).toLowerCase() === t)
        .sort((a, b) => poolUsd(b) - poolUsd(a));
      // a pool with almost nothing in it says any price (a spam token at $24 from a $0 pool): no price then
      const price = poolUsd(mine[0]) >= 1_000 ? Number(mine[0]?.priceUsd) : NaN;
      const v = mine.length
        ? { image: mine.find(p => p?.info?.imageUrl)?.info.imageUrl as string | undefined, priceUsd: Number.isFinite(price) ? price : null }
        : null;
      dexCache.set(`${chainId}:${t}`, { at: Date.now(), v });
      if (v) out.set(t, v);
    }
  }));
  return out;
}
