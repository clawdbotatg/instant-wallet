import "server-only";
import { isAddress } from "viem";
import { ETH, chainById } from "@/lib/chains";
import { alchemyNetwork } from "@/lib/rpcServer";
import { Capped } from "@/lib/capped";

/** A coin's price over time, for the chart and the 24-hour change: [seconds, dollars], oldest first. */
export type Point = [number, number];
export const RANGES = { d: { sec: 86_400, interval: "5m" }, w: { sec: 7 * 86_400, interval: "1h" }, m: { sec: 30 * 86_400, interval: "1h" }, y: { sec: 365 * 86_400, interval: "1d" } } as const;
export type Range = keyof typeof RANGES;

// Alchemy's Prices API gives one coin's history per call, so every answer is kept, three times over: in this
// server's memory, at our CDN (one answer for everyone, the server isn't even asked) and on the device. A day's
// (5-minute points) for 5 minutes, a week's and a month's for 30, a year's for 6 hours. A coin it has no history for is kept as none for 30 minutes (spam: most coins).
// A failed call is not kept.
const DAY_MS = 5 * 60_000;
const LONG_MS = 30 * 60_000;
const YEAR_MS = 6 * 3600_000; // a year is one point a day
/** How long an answer is good for, in seconds: our CDN and the page keep it that long too (app/api/chart, lib/price.ts). */
export const keepSec = (range: Range) => (range === "d" ? DAY_MS : range === "y" ? YEAR_MS : LONG_MS) / 1000;
const cache = new Capped<string, { at: number; v: Point[] }>(5_000);
const asked = new Map<string, Promise<Point[]>>(); // one call per coin at a time, however many pages ask

export function history(chainId: number, asset: string, range: Range): Promise<Point[]> {
  const info = chainById(chainId);
  const key = process.env.ALCHEMY_API_KEY;
  const coin = asset.toLowerCase() === ETH.toLowerCase();
  const network = alchemyNetwork(chainId);
  if (!info || !key || (!coin && (!network || !isAddress(asset)))) return Promise.resolve([]);
  // a network's own coin is asked by its symbol: ETH is one coin on every network it is the coin of
  const k = `${coin ? info.native.symbol.toUpperCase() : `${chainId}:${asset.toLowerCase()}`}:${range}`;
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < (hit.v.length ? keepSec(range) * 1000 : LONG_MS)) return Promise.resolve(hit.v);
  if (asked.has(k)) return asked.get(k)!;
  const { sec, interval } = RANGES[range];
  const now = Date.now();
  const p = fetch(`https://api.g.alchemy.com/prices/v1/${key}/tokens/historical`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...(coin ? { symbol: info.native.symbol } : { network, address: asset }), startTime: new Date(now - sec * 1000).toISOString(), endTime: new Date(now).toISOString(), interval }),
    cache: "no-store",
    signal: AbortSignal.timeout(6_000),
  })
    .then(async r => {
      const j = await r.json().catch(() => null);
      if (!Array.isArray(j?.data)) {
        if (r.status === 404 || r.status === 400) cache.set(k, { at: Date.now(), v: [] }); // a coin they don't know
        return hit?.v ?? [];
      }
      const v: Point[] = [];
      for (const d of j.data) {
        const t = Math.floor(Date.parse(d?.timestamp) / 1000);
        const usd = Number(d?.value);
        if (Number.isFinite(t) && Number.isFinite(usd) && usd > 0) v.push([t, usd]);
      }
      cache.set(k, { at: Date.now(), v });
      return v;
    })
    .catch(() => hit?.v ?? [])
    .finally(() => asked.delete(k));
  asked.set(k, p);
  return p;
}

/** A coin's price 24 hours ago, in dollars: the page sets today's price against it. null: not known. */
export async function dayAgo(chainId: number, asset: string): Promise<number | null> {
  const v = await history(chainId, asset, "d");
  // a day of 5-minute points; a coin with a few stray points has no day to compare
  if (v.length < 2 || v[v.length - 1][0] - v[0][0] < 20 * 3600) return null;
  return v[0][1];
}
