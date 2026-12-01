import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, isHash } from "viem";
import { fromLocalCopy } from "@/lib/local";
import { SLOT_S, poolFrom } from "@/lib/mempool";

export const dynamic = "force-dynamic";

/**
 * What your node's mempool knows about a transaction (lib/mempool.ts), on a copy on your own computer (404 on our
 * site). The node is RPC_URL_<chainId>, else the one set in Settings → Balances and prices (kept by your indexer).
 * Never Alchemy: its mempool isn't yours.
 *   GET ?chainId=1&hash=0x… → a Pool (big numbers as text), or { at: null } with no node for that network
 */
const nodes = new Map<number, { url: string | null; at: number }>();
async function nodeFor(chainId: number): Promise<string | null> {
  const had = nodes.get(chainId);
  if (had && Date.now() - had.at < 30_000) return had.url;
  let url: string | null = process.env[`RPC_URL_${chainId}`] || null;
  if (!url && process.env.INDEXER_URL) {
    const j = await fetch(`${process.env.INDEXER_URL}/node`, { signal: AbortSignal.timeout(3000), cache: "no-store" })
      .then(r => r.json())
      .catch(() => null);
    url = j?.nodes?.[chainId] || null;
  }
  if (url && /alchemy\.com/.test(url)) url = null;
  nodes.set(chainId, { url, at: Date.now() });
  return url;
}

export async function GET(req: NextRequest) {
  if (!fromLocalCopy(req)) return NextResponse.json({ error: "not here" }, { status: 404 });
  const chainId = Number(req.nextUrl.searchParams.get("chainId"));
  const hash = req.nextUrl.searchParams.get("hash") || "";
  if (!SLOT_S[chainId] || !isHash(hash)) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const url = await nodeFor(chainId);
  if (!url) return NextResponse.json({ at: null });
  const pc = createPublicClient({ transport: http(url, { timeout: 5000, batch: true }) });
  const p = await poolFrom(pc as any, hash);
  return NextResponse.json(p ? { ...p, cap: p.cap?.toString(), nextBase: p.nextBase?.toString() } : { at: null });
}
