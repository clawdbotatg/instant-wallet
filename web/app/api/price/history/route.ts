import { tooMany } from "@/lib/limit";
import { NextResponse } from "next/server";
import { isAddress } from "viem";
import { alchemyNetwork } from "@/lib/rpcServer";
import { chainById } from "@/lib/chains";
import { noExternal } from "@/lib/noext";
import { Capped } from "@/lib/capped";

export const dynamic = "force-dynamic";

// how far back, and how far apart Alchemy's points are
const RANGES: Record<string, { sec: number; interval: string }> = {
  "1d": { sec: 86_400, interval: "5m" },
  "7d": { sec: 7 * 86_400, interval: "1h" },
  "30d": { sec: 30 * 86_400, interval: "1d" },
};
const MAX_COINS = 12;
const MAX_POINTS = 96;
const KEEP_MS = 10 * 60_000;
type Points = [number, number][]; // [seconds, dollars]
const cache = new Capped<string, { at: number; v: Points }>(5_000);

/**
 * `GET /api/price/history?coins=<chain>:<token|eth>,…&range=1d|7d|30d` -> `{range, coins: {"<chain>:<token>": [[seconds, usd], …]}}`.
 * Past prices for the app's home screen widgets (the graph). 12 coins at most, 96 points each, oldest first.
 * `eth` is the network's own coin (POL, BNB, …). A coin Alchemy has no history for is left out. No wallet address
 * is sent here: the widget multiplies by its own balances.
 */
export async function GET(req: Request) {
  if (await tooMany(req, "price-history", 600, 3600)) return Response.json({ error: "Too many. Wait a bit." }, { status: 429 }); // paid reads, per IP
  const q = new URL(req.url).searchParams;
  const range = RANGES[q.get("range") ?? "1d"] ? (q.get("range") ?? "1d") : "1d";
  const { sec, interval } = RANGES[range];
  const out: Record<string, Points> = {};
  let failed = false;
  const key = process.env.ALCHEMY_API_KEY;
  const asked = [...new Set((q.get("coins") ?? "").toLowerCase().split(",").filter(Boolean))].slice(0, MAX_COINS);
  if (!key || noExternal()) return NextResponse.json({ range, coins: out });
  const end = Math.floor(Date.now() / 300_000) * 300; // 5 minute steps, so asks close together share an answer
  await Promise.all(
    asked.map(async coin => {
      const [c, token] = coin.split(":");
      const info = chainById(Number(c));
      if (!info || !(token === "eth" || isAddress(token))) return;
      const network = alchemyNetwork(info.id);
      const sym = info.native.symbol;
      if (token === "eth" && info.nativeIsUsdc) return;
      if (token !== "eth" && !network) return;
      // the network's own coin is asked by its symbol, so ETH on any network is one cached answer
      const ck = `${range}:${token === "eth" ? sym : `${network}:${token}`}`;
      const hit = cache.get(ck);
      if (hit && Date.now() - hit.at < KEEP_MS) {
        if (hit.v.length) out[coin] = hit.v;
        return;
      }
      const j = await fetch(`https://api.g.alchemy.com/prices/v1/${key}/tokens/historical`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(token === "eth" ? { symbol: sym } : { network, address: token }),
          startTime: new Date((end - sec) * 1000).toISOString(),
          endTime: new Date(end * 1000).toISOString(),
          interval,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(6_000),
      })
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null);
      if (!j) return void (failed = true); // a failed ask isn't kept: the next one tries again
      const all: Points = (Array.isArray(j.data) ? j.data : [])
        .map((p: any): [number, number] => [Math.floor(Date.parse(p?.timestamp) / 1000), Number(p?.value)])
        .filter(([t, v]: [number, number]) => Number.isFinite(t) && Number.isFinite(v) && v > 0);
      // every n-th point, always with the last one
      const n = Math.ceil(all.length / MAX_POINTS) || 1;
      const v = all.filter((_, i) => (all.length - 1 - i) % n === 0);
      cache.set(ck, { at: Date.now(), v });
      if (v.length) out[coin] = v;
    }),
  );
  return NextResponse.json({ range, coins: out }, { headers: { "Cache-Control": failed ? "no-store" : "public, max-age=300" } });
}
