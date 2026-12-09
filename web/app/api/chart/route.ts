import { tooMany } from "@/lib/limit";
import { NextResponse } from "next/server";
import { isAddress } from "viem";
import { chainById } from "@/lib/chains";
import { RANGES, type Range, dayAgo, history, keepSec } from "@/lib/history";

export const dynamic = "force-dynamic";

const MAX_COINS = 30; // Home asks for its biggest rows

/**
 * `GET /api/chart?chain=<id>&token=0x…&range=d|w|m|y` -> `{points: [[seconds, dollars], …]}`: a coin's price over a
 * day, a week, a month or a year (0x000…0: the network's own coin). None when it isn't known.
 * `GET /api/chart?coins=1:0x…,8453:0x…` (30 at most) -> `{was: {"1:0x…": 1451.96}}`: each coin's price 24 hours
 * ago, in dollars. A coin with no history is left out.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const coins = q.get("coins");
  if (coins !== null) {
    const list = [...new Set(coins.toLowerCase().split(","))]
      .map(c => c.split(":"))
      .filter(([id, a]) => chainById(Number(id)) && isAddress(a ?? ""))
      .slice(0, MAX_COINS);
    // paid reads, per IP, counted per coin: an open Home asks for its rows every 5 minutes (360 an hour at most)
    if (await tooMany(req, "chart-day", 6000, 3600, list.length || 1)) return Response.json({ error: "Too many. Wait a bit." }, { status: 429 });
    const was: Record<string, number> = {};
    await Promise.all(
      list.map(async ([id, a]) => {
        const v = await dayAgo(Number(id), a).catch(() => null);
        if (v !== null) was[`${id}:${a}`] = v;
      }),
    );
    // the CDN keeps it 5 minutes (the page sends its coins in one order, so a reload or a second device is the same ask)
    return NextResponse.json({ was }, { headers: { "Cache-Control": Object.keys(was).length ? "public, max-age=60, s-maxage=300" : "no-store" } });
  }
  if (await tooMany(req, "chart", 600, 3600)) return Response.json({ error: "Too many. Wait a bit." }, { status: 429 });
  const id = Number(q.get("chain"));
  const token = q.get("token") ?? "";
  const range = (q.get("range") ?? "d") as Range;
  if (!chainById(id) || !isAddress(token) || !RANGES[range]) return NextResponse.json({ error: "chain, token and range required" }, { status: 400 });
  const points = await history(id, token, range).catch(() => null);
  // failed is not "no history": the page asks again (it drew a blank chart on an empty answer)
  if (!points) return NextResponse.json({ error: "Couldn't get it. Try again." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json({ points }, { headers: { "Cache-Control": points.length ? `public, max-age=60, s-maxage=${keepSec(range)}, stale-while-revalidate=${keepSec(range)}` : "no-store" } });
}
