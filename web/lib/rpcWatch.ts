import "server-only";
import { kv } from "./kv";
import { EVERY, ipOf } from "./limit";

/**
 * Limits and watching for the RPC proxy (app/api/rpc): our Alchemy key.
 * Per IP, per minute, hour and day, in weight: a costly call (logs, transfer history, proofs) counts HEAVY.
 * The whole site is only watched, never blocked: a launch-day rush of real people must not lock everyone out.
 * The numbers live in the store (iws:rpc:limits, JSON), so they change within 5 minutes, no deploy:
 *   kv SET iws:rpc:limits '{"min":2000,"hour":24000,"day":120000,"heavy":5,"siteHour":200000}'
 * Telegram (OPS_TELEGRAM_CHAT, with the alerts bot): an IP past half a limit or blocked, once a day each; the site
 * past siteHour, once an hour; a daily summary (dailySummary, from the alerts watcher).
 */
// One load of a wallet's home page is about 200 in its first 10 seconds (measured 11-19: Austin's own page, two
// loads in a minute, was blocked at 300). So the minute takes 5 loads, the hour 60, the day 300.
export const DEFAULTS = { min: 1000, hour: 12_000, day: 60_000, heavy: 5, siteHour: 100_000 };
type Limits = typeof DEFAULTS;
const HEAVY = new Set(["eth_getLogs", "alchemy_getAssetTransfers", "alchemy_getTokenBalances", "eth_getProof", "eth_createAccessList"]);
const P = "iws:rpc:";

let cached: { at: number; v: Limits } | null = null;
export async function limits(): Promise<Limits> {
  if (cached && Date.now() - cached.at < 300_000) return cached.v;
  const raw = await kv(["GET", P + "limits"]).catch(() => null);
  let v = DEFAULTS;
  try {
    if (raw) v = { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {}
  cached = { at: Date.now(), v };
  return v;
}

// one round trip: each window's count up (its life set when it has none), the site's, and the day's top list.
// ARGV: the weight, the IP, where it is, the weight for the minute alone (what was asked since that minute began).
const SCRIPT = `local function bump(k,w,ttl) local n=redis.call('INCRBY',k,w) if redis.call('TTL',k)<0 then redis.call('EXPIRE',k,ttl) end return n end
local w=tonumber(ARGV[1])
local r={bump(KEYS[1],tonumber(ARGV[4]),70),bump(KEYS[2],w,3700),bump(KEYS[3],w,90000),bump(KEYS[4],w,7200),bump(KEYS[5],w,180000)}
redis.call('ZINCRBY',KEYS[6],w,ARGV[2]) redis.call('EXPIRE',KEYS[6],180000)
if ARGV[3]~='' then redis.call('HSETNX',KEYS[7],ARGV[2],ARGV[3]) redis.call('EXPIRE',KEYS[7],180000) end
return r`;

// Each IP's counts are kept in this server's memory and written to the store once every EVERY (lib/limit.ts says
// why): n = the store's five counts at the last write, pend = asked since, pendMin = of that, in this minute.
type Seen = { n: number[]; stamp: string[]; pend: number; pendMin: number; at: number };
const seen: Map<string, Seen> = ((globalThis as any).__iwsRpcSeen ??= new Map());
const told: Set<string> = ((globalThis as any).__iwsRpcTold ??= new Set());

/** Where an IP is, from the host's own headers (Vercel): "Denver, CO, US, AS7922". No lookup service: an IP never leaves us. */
function whereOf(req: Request): string {
  const h = (k: string) => {
    const v = req.headers.get("x-vercel-ip-" + k) ?? "";
    try {
      return decodeURIComponent(v).slice(0, 60);
    } catch {
      return v.slice(0, 60);
    }
  };
  const as = h("as-number");
  return [h("city"), h("country-region"), h("country"), as && "AS" + as].filter(Boolean).join(", ");
}

/** Counts this call; a reason when this IP is over a limit (the call is refused), else null. Never throws. */
export async function rpcCheck(req: Request, methods: string[]): Promise<string | null> {
  try {
    const L = await limits();
    const w = methods.reduce((a, m) => a + (HEAVY.has(m) ? L.heavy : 1), 0);
    const ip = ipOf(req);
    const t = new Date().toISOString(), day = t.slice(0, 10), hour = t.slice(0, 13);
    const keys = [`${P}m:${ip}:${t.slice(0, 16)}`, `${P}h:${ip}:${hour}`, `${P}d:${ip}:${day}`, `${P}site:${hour}`, `${P}site:${day}`, `${P}top:${day}`, `${P}where:${day}`];
    const where = whereOf(req), at = where ? ` (${where})` : "";
    const now = Date.now(), stamp = [t.slice(0, 16), hour, day, hour, day];
    let s = seen.get(ip);
    if (!s) {
      if (seen.size > 20_000) for (const [x, e] of seen) if (now - e.at > 120_000) seen.delete(x);
      seen.set(ip, (s = { n: [0, 0, 0, 0, 0], stamp, pend: 0, pendMin: 0, at: 0 }));
    }
    // a window that rolled over starts again
    for (let i = 0; i < 5; i++) if (s.stamp[i] !== stamp[i]) (s.n[i] = 0), (s.stamp[i] = stamp[i]), i || (s.pendMin = 0);
    s.pend += w;
    s.pendMin += w;
    if (now - s.at >= EVERY) {
      const d = s.pend, dm = s.pendMin, add = [dm, d, d, d, d];
      s.pend = s.pendMin = 0;
      s.at = now;
      try {
        s.n = (await kv(["EVAL", SCRIPT, keys.length, ...keys, d, ip, where, dm])).map(Number);
      } catch (e: any) {
        if (/no scripts/.test(String(e?.message))) {
          // the memory store (local dev): plain counts, no top list
          for (const [i, ttl] of [70, 3700, 90000, 7200, 180000].entries()) {
            await kv(["SET", keys[i], 0, "EX", ttl, "NX"]);
            s.n[i] = Number(await kv(["INCRBY", keys[i], add[i]]));
          }
        } else s.n = s.n.map((x, i) => x + add[i]); // the store down: counted here alone
      }
    }
    const n = s.n.map((x, i) => x + (i ? s!.pend : s!.pendMin));
    const [m, h, d, sh] = n;
    // what asked: each method's count in this request, and the page it came from (path only), so an alert names the screen
    const n2: Record<string, number> = {};
    for (const x of methods) n2[x] = (n2[x] ?? 0) + 1;
    let from = "";
    try {
      const u = new URL(req.headers.get("referer") ?? "");
      from = ` From ${u.host}${u.pathname.replace(/0x[0-9a-fA-F]{6,}/g, "0x…")}.`; // never which wallet
    } catch {}
    const what = `${Object.entries(n2).map(([k, v]) => `${k} ×${v}`).join(", ")}.${from}`;
    const over = m > L.min ? "minute" : h > L.hour ? "hour" : d > L.day ? "day" : "";
    const half = m > L.min / 2 || h > L.hour / 2 || d > L.day / 2;
    if (over && (await first(`blocked:${ip}:${day}`, 90000)))
      void tell(`🚫 RPC: ${ip}${at} blocked (over the ${over} limit). Today ${d} of ${L.day}; this hour ${h} of ${L.hour}. Asked now: ${what}`);
    else if (half && (await first(`half:${ip}:${day}`, 90000)))
      void tell(`⚠️ RPC: ${ip}${at} past half a limit. This minute ${m}/${L.min}, hour ${h}/${L.hour}, day ${d}/${L.day}. Asked now: ${what}`);
    if (sh > L.siteHour && (await first(`sitehot:${hour}`, 7200)))
      void tell(`📈 RPC: the whole site is at ${sh} this hour (watch line ${L.siteHour}). Not blocking anyone.`);
    return over ? `Too many reads this ${over}. Wait a bit.` : null;
  } catch {
    return null; // the store down: reads still work
  }
}

// said once: asked of the store once for each server (a blocked IP's every call was a store request)
const first = async (k: string, ttl: number) => {
  if (told.has(k)) return false;
  if (told.size > 5000) told.clear();
  told.add(k);
  return (await kv(["SET", P + "said:" + k, 1, "NX", "EX", ttl]).catch(() => null)) === "OK";
};

export async function tell(text: string): Promise<boolean> {
  const chat = process.env.OPS_TELEGRAM_CHAT, token = process.env.TELEGRAM_BOT_TOKEN;
  if (!chat || !token) return false;
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: `Instant Wallet: ${text}`, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  return !!r?.ok;
}

/** Yesterday's RPC use, once a day (called by the alerts watcher, every 5 min). */
export async function dailySummary() {
  const y = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
  if (!(await first(`summary:${y}`, 3 * 86400))) return;
  const total = Number((await kv(["GET", `${P}site:${y}`]).catch(() => 0)) || 0);
  const top: string[] = await kv(["ZREVRANGE", `${P}top:${y}`, 0, 4, "WITHSCORES"]).catch(() => []);
  const ips = Number(await kv(["ZCARD", `${P}top:${y}`]).catch(() => 0));
  const L = await limits();
  const ipList = (top ?? []).filter((_, i) => i % 2 === 0);
  const where: (string | null)[] = ipList.length ? await kv(["HMGET", `${P}where:${y}`, ...ipList]).catch(() => []) : [];
  const lines = [];
  for (let i = 0; i + 1 < (top?.length ?? 0); i += 2) lines.push(`  ${top[i]}${where?.[i / 2] ? ` (${where[i / 2]})` : ""}: ${top[i + 1]}${Number(top[i + 1]) > L.day ? " (blocked)" : ""}`);
  await tell(`📊 RPC on ${y}: ${total} (weighted) from ${ips} IPs. Limits per IP: ${L.min}/min, ${L.hour}/hour, ${L.day}/day.\nTop:\n${lines.join("\n") || "  none"}`);
}
