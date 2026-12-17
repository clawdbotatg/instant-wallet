import { NextRequest, NextResponse } from "next/server";
import { Capped } from "@/lib/capped";
import { getAddress, isAddress } from "viem";
import { CHAINS, chainById } from "@/lib/chains";
import { tooMany } from "@/lib/limit";
import type { Position } from "@/lib/types";

export const dynamic = "force-dynamic";

// Zerion's chain names for ours
const ZERION: Record<number, string> = {
  8453: "base",
  1: "ethereum",
  42161: "arbitrum",
  10: "optimism",
  4663: "robinhood",
  137: "polygon",
  43114: "avalanche",
  56: "binance-smart-chain",
  100: "xdai",
  42220: "celo",
  146: "sonic",
  999: "hyperevm",
  9745: "plasma",
  5042: "arc",
};

const CACHE_MS = 60_000;
const cache = new Capped<string, { at: number; v: Position[] }>(2_000);

// ---- your own positions service (POSITIONS_URL, github.com/clawdbotatg/iw-positions; a copy on your own computer):
// Aave, Spark, Compound, Morpho and Uniswap v3 positions read from your node. Which networks it reads is asked once
// a minute.
let ownChains: { at: number; v: Promise<number[]> } | null = null;
function positionsChains(): Promise<number[]> {
  const url = process.env.POSITIONS_URL;
  if (!url) return Promise.resolve([]);
  if (ownChains && Date.now() - ownChains.at < 60_000) return ownChains.v;
  const v = fetch(`${url}/status`, { signal: AbortSignal.timeout(3000), cache: "no-store" })
    .then(r => r.json())
    .then(j => (j.networks ?? []).map((c: { id: number }) => Number(c.id)).filter((id: number) => chainById(id)))
    .catch(() => [] as number[]);
  ownChains = { at: Date.now(), v };
  return v;
}

/** A wallet's positions from your own service, and the networks it read. Null when it isn't set up or didn't answer
 * (the first ask for a wallet searches its history: a slow node may not answer in time, the next ask will). */
async function fromOwn(wallet: string, fresh: boolean): Promise<{ ids: number[]; positions: Position[] } | null> {
  const ids = await positionsChains();
  if (!ids.length) return null;
  const j = await fetch(`${process.env.POSITIONS_URL}/positions?address=${wallet}${fresh ? "&fresh=1" : ""}`, { signal: AbortSignal.timeout(20_000), cache: "no-store" })
    .then(r => (r.ok ? r.json() : null))
    .catch(() => null);
  if (!Array.isArray(j?.positions)) return null;
  if (j.failed?.length) console.error("iw-positions:", String(j.failed.join("; ")).slice(0, 300));
  const positions: Position[] = (j.positions as Position[])
    .filter(p => ids.includes(p.chainId))
    .map(p => ({ id: String(p.id), chainId: p.chainId, name: String(p.name), protocol: String(p.protocol), type: String(p.type), usd: Number(p.usd) || 0, tokens: (p.tokens ?? []).map(String), receipts: (p.receipts ?? []).map(r => String(r).toLowerCase()), url: p.url && /^https:\/\//.test(p.url) ? p.url : undefined }));
  return { ids, positions };
}

/**
 * `GET /api/positions?address=0x…` — DeFi positions (pools, vaults, stakes, loans) on our chains, one row per
 * position with its tokens summed. From your own positions service (POSITIONS_URL) on the networks it reads, from
 * Zerion on the rest. Empty without either. `&fresh=1` skips the 60 s cache (after a move).
 */
export async function GET(req: NextRequest) {
  const a = req.nextUrl.searchParams.get("address");
  if (!a || !isAddress(a)) return NextResponse.json({ error: "address required" }, { status: 400 });
  const wallet = getAddress(a);
  const key = process.env.ZERION_API_KEY;
  if (!key && !process.env.POSITIONS_URL) return NextResponse.json({ positions: [] });
  const hit = cache.get(wallet);
  // fresh=1 skips the cache, but not one a few seconds old
  const fresh = !!req.nextUrl.searchParams.get("fresh");
  const keep = fresh ? 5_000 : CACHE_MS;
  if (hit && Date.now() - hit.at < keep) return NextResponse.json({ positions: hit.v });
  const own = await fromOwn(wallet, fresh);
  const done = (v: Position[]) => {
    cache.set(wallet, { at: Date.now(), v });
    return NextResponse.json({ positions: v });
  };
  const byOwn = (x: Position, y: Position) => y.usd - x.usd;
  // the networks Zerion is asked for: ours, less the ones your own service read
  const rest = CHAINS.filter(c => ZERION[c.id] && !own?.ids.includes(c.id));
  if (!key || !rest.length) {
    if (own) return done([...own.positions].sort(byOwn));
    // your own service reads these networks and hasn't answered yet (a wallet's first read searches its history,
    // and carries on after we stop waiting): an error, so the wallet asks again in 15 s. An empty list would say
    // "no positions" and stay on screen.
    if ((await positionsChains()).length) return NextResponse.json({ error: "Still reading your positions" }, { status: 503 });
    return NextResponse.json({ positions: [] });
  }
  // every call past here is a paid Zerion call: one IP gets 120 an hour, then the last answer we have
  if (await tooMany(req, "positions", 120, 3600)) return hit ? NextResponse.json({ positions: hit.v }) : NextResponse.json({ error: "Too many reads. Try again later." }, { status: 429 });
  const byZerion = new Map(rest.map(c => [ZERION[c.id], c.id]));
  const q = new URLSearchParams({
    "filter[positions]": "only_complex",
    "filter[trash]": "only_non_trash",
    "filter[chain_ids]": [...byZerion.keys()].join(","),
    currency: "usd",
    sort: "value",
  });
  const r = await fetch(`https://api.zerion.io/v1/wallets/${wallet}/positions/?${q}`, {
    headers: { Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`, accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  const j = r?.ok ? await r.json().catch(() => null) : null;
  if (!j?.data) return own ? NextResponse.json({ positions: [...own.positions].sort(byOwn) }) : NextResponse.json({ error: "Zerion didn't answer" }, { status: 502 });
  const groups = new Map<string, Position & { top: number }>();
  for (const x of j.data) {
    const at = x.attributes ?? {};
    const chainId = byZerion.get(x.relationships?.chain?.data?.id);
    if (!chainId || !at.flags?.displayable) continue;
    const v = Number(at.value) || 0;
    const usd = at.position_type === "loan" ? -v : v;
    const id = at.group_id || x.id;
    const g = groups.get(id);
    const sym = at.fungible_info?.symbol;
    // the token held for it (aBasUSDC for an Aave deposit), on this chain
    const receipt: string | undefined = at.receipt?.fungible_info?.implementations
      ?.find((i: { chain_id?: string; address?: string }) => i.chain_id === x.relationships?.chain?.data?.id)
      ?.address?.toLowerCase();
    if (g) {
      g.usd += usd;
      if (sym && !g.tokens.includes(sym)) g.tokens.push(sym);
      if (receipt && !g.receipts!.includes(receipt)) g.receipts!.push(receipt);
      if (v > g.top) Object.assign(g, { top: v, type: at.position_type });
    } else
      groups.set(id, {
        id,
        chainId,
        name: at.name || at.protocol || "Position",
        protocol: at.protocol || "",
        type: at.position_type || "",
        usd,
        tokens: sym ? [sym] : [],
        receipts: receipt ? [receipt] : [],
        icon: at.application_metadata?.icon?.url,
        url: at.application_metadata?.url,
        top: v,
      });
  }
  const positions: Position[] = [
    ...(own?.positions ?? []),
    ...[...groups.values()].map(({ top, ...p }) => p).filter(p => Math.abs(p.usd) >= 1), // dust rewards and leftovers
  ].sort(byOwn);
  return done(positions);
}
