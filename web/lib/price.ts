import { nativeSymbol } from "@/lib/chains";

/** ETH in dollars, from our price server (it asked Coinbase from the browser: one more host that saw every review
 * screen). 0: not known. */
export const ethUsd = (): Promise<number> => nativeUsd(1);

/** Any chain's native coin in dollars (ETH, POL, BNB, …), kept a minute (a page can stay open for days). 0: not known. */
const native = new Map<number, { at: number; was: number; p: Promise<number> }>();
export function nativeUsd(chain: number): Promise<number> {
  const chainId = nativeSymbol(chain) === "ETH" ? 1 : chain; // one price for ETH everywhere
  const had = native.get(chainId);
  if (had && Date.now() - had.at < 60_000) return had.p;
  const e = { at: Date.now(), was: had?.was ?? 0, p: Promise.resolve(0) };
  e.p = fetch(`/api/price?chain=${chainId}`)
    .then(r => r.json())
    .then(j => Number(j?.usd) || 0, () => 0)
    .then(v => {
      if (v) return (e.was = v);
      e.at = 0; // not answered: the last price stands, and the next ask tries again
      return e.was;
    });
  native.set(chainId, e);
  return e.p;
}

/** Tokens in dollars, by address (lowercase), from our price server. A token with no price is left out. */
export async function tokensUsd(chainId: number, tokens: string[]): Promise<Record<string, number>> {
  if (!tokens.length) return {};
  const j = await fetch(`/api/price?chain=${chainId}&tokens=${tokens.join(",")}`).then(r => r.json()).catch(() => null);
  return j?.usd ?? {};
}

/** A coin as the price server names it: "8453:0x…" (lowercase). */
export const coinKey = (a: { chainId: number; asset: string }) => `${a.chainId}:${a.asset.toLowerCase()}`;

// Kept on the device, so a reload or the next visit draws at once and asks for nothing still fresh. As long as the
// server keeps the same answer (lib/history.ts): a day 5 minutes, a week or a month 30, a year 6 hours.
const DAY_MS = 5 * 60_000;
const KEEP_MS: Record<ChartRange, number> = { d: DAY_MS, w: 30 * 60_000, m: 30 * 60_000, y: 6 * 3600_000 };
const WAS = "iws.dayWas", LINES = "iws.charts", MAX_LINES = 12;
function read<T>(k: string): Record<string, T> {
  try {
    return JSON.parse(localStorage.getItem(k) ?? "{}") ?? {};
  } catch {
    return {};
  }
}
function write(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {} // full, or private mode: nothing is kept
}

/** Each coin's price 24 hours ago, in dollars, as this device last heard it (maybe old: better than nothing while the new one comes). */
export function dayAgoKept(): Record<string, number> {
  return Object.fromEntries(Object.entries(read<[number, number]>(WAS)).filter(([, e]) => e[1] > 0).map(([k, e]) => [k, e[1]]));
}

/** Each coin's price 24 hours ago, in dollars, from our price server: only the coins this device has nothing fresh
 * for (5 minutes). A coin with no history is left out. */
export async function dayAgo(coins: { chainId: number; asset: string }[]): Promise<Record<string, number>> {
  const kept = read<[number, number]>(WAS);
  const now = Date.now();
  const ask = coins.map(coinKey).filter(k => !(kept[k] && now - kept[k][0] < DAY_MS)).sort(); // sorted: the same coins are the same ask, for the CDN
  if (!ask.length) return {};
  const j = await fetch(`/api/chart?coins=${ask.join(",")}`).then(r => r.json()).catch(() => null);
  const was: Record<string, number> = j?.was ?? {};
  if (j?.was) {
    const next = { ...read<[number, number]>(WAS) };
    for (const k of ask) next[k] = [now, was[k] ?? 0]; // 0: no history, not asked again for 5 minutes either
    for (const k of Object.keys(next)) if (now - next[k][0] > 86_400_000) delete next[k]; // a coin not seen for a day
    write(WAS, next);
  }
  return was;
}

/** A coin's price over a day, a week, a month or a year: [seconds, dollars], oldest first. None: not known. */
export type ChartRange = "d" | "w" | "m" | "y";
type Line = { at: number; v: [number, number][] };
/** A coin's line as this device last drew it, and whether it is fresh enough not to ask again. */
export function chartKept(a: { chainId: number; asset: string }, range: ChartRange): { v: [number, number][]; fresh: boolean } | null {
  const e = read<Line>(LINES)[`${coinKey(a)}:${range}`];
  return e?.v?.length ? { v: e.v, fresh: Date.now() - e.at < KEEP_MS[range] } : null;
}
/** []: the coin has no history. null: the ask failed, twice more after the first (the caller keeps what it has and asks again). */
export async function chartPoints(a: { chainId: number; asset: string }, range: ChartRange): Promise<[number, number][] | null> {
  let v: [number, number][] | null = null;
  for (const wait of [0, 800, 2000]) {
    if (wait) await new Promise(r => setTimeout(r, wait));
    const j = await fetch(`/api/chart?chain=${a.chainId}&token=${a.asset.toLowerCase()}&range=${range}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (Array.isArray(j?.points)) {
      v = j.points;
      break;
    }
  }
  if (!v) return null;
  if (v.length > 1) {
    const all = { ...read<Line>(LINES), [`${coinKey(a)}:${range}`]: { at: Date.now(), v: v.map(([t, p]) => [t, Number(p.toPrecision(7))] as [number, number]) } };
    const keys = Object.keys(all).sort((x, y) => all[y].at - all[x].at);
    for (const k of keys.slice(MAX_LINES)) delete all[k]; // the 12 lines looked at last
    write(LINES, all);
  }
  return v;
}
