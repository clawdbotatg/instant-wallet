import "server-only";
import { createHash } from "node:crypto";
import { kv } from "./kv";

export const ipOf = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "?";

/**
 * Counting without wearing out the store (12-08: the store's plan ran out of requests on the 8th of the month, and
 * every relayed send was refused; a wallet's home page was about 200 store requests in its first 10 seconds).
 *   - A small limit (EXACT or under: a send, a name, mail) is counted in the store every time, in one request.
 *   - A big one (reads) is counted in this server's memory and written to the store once every EVERY for each key,
 *     which is also when this server learns what the others counted. So a caller can pass a big limit by at most
 *     what it asks in EVERY, on each server.
 * The store's own number: its plan's requests a month (docs/STORE.md).
 */
export const EVERY = 30_000;
const EXACT = 300;
type Count = { base: number; pend: number; at: number; until: number };
const counts: Map<string, Count> = ((globalThis as any).__iwsLim ??= new Map());

// the count up by n, and a life if it has none: one request, and a counter is never left without a life
const BUMP = "local n=redis.call('INCRBY',KEYS[1],ARGV[1]) if redis.call('TTL',KEYS[1])<0 then redis.call('EXPIRE',KEYS[1],ARGV[2]) end return n";
async function bump(k: string, n: number, sec: number): Promise<number> {
  try {
    return Number(await kv(["EVAL", BUMP, 1, k, n, sec]));
  } catch (e: any) {
    if (!/no scripts/.test(String(e?.message))) throw e;
    await kv(["SET", k, 0, "EX", sec, "NX"]); // the memory store (local dev): the life first, then the count
    return Number(await kv(["INCRBY", k, n]));
  }
}

/** True when `k` has been counted past `max` in `sec` seconds. The store down: counted here alone, nobody refused for that. */
async function over(k: string, n: number, max: number, sec: number): Promise<boolean> {
  if (max <= EXACT) return bump(k, n, sec).then(v => v > max, () => false);
  const now = Date.now();
  let c = counts.get(k);
  if (!c || c.until <= now) {
    if (counts.size > 20_000) for (const [x, e] of counts) if (e.until <= now) counts.delete(x);
    counts.set(k, (c = { base: 0, pend: 0, at: 0, until: now + sec * 1000 }));
  }
  c.pend += n;
  if (now - c.at >= EVERY) {
    const d = c.pend;
    c.pend = 0;
    c.at = now;
    c.base = await bump(k, d, sec).catch(() => c!.base + d);
  }
  return c.base + c.pend > max;
}

/**
 * True when this IP has asked for `name` more than `max` times in `sec` seconds. For routes anyone can call that
 * cost us money or storage. The limits sit far above what a person does (a room on one Wi-Fi shares an IP).
 * If the store is down, nobody is limited: the route keeps working.
 */
export const tooMany = (req: Request, name: string, max: number, sec: number, n = 1): Promise<boolean> => over(`iws:lim:${name}:${ipOf(req)}`, n, max, sec);

/**
 * The same count, by a key of our choosing instead of the caller's IP (an email address: however many callers ask,
 * one address gets only so much mail). The key is kept as its hash, never as it is.
 */
export const tooManyOf = (name: string, key: string, max: number, sec: number): Promise<boolean> =>
  over(`iws:lim:${name}:${createHash("sha256").update(key.trim().toLowerCase()).digest("hex").slice(0, 32)}`, 1, max, sec);
