/**
 * No external traffic follows the mode on a copy on your own computer (docs/MODES.md, lib/noext.ts, lib/local.ts):
 * mountain man turns it on where you have a node, finance bro leaves it off, and the Settings switch, once flipped
 * by hand, stays whatever the mode is. The real route, a real folder, a fake page.
 *   npx tsx tools/noext-default-check.mts
 */
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "iw-noext-"));
process.env.KV_FILE = join(dir, "kv.json");
delete process.env.VERCEL;
delete process.env.INDEXER_URL;
for (const k of Object.keys(process.env)) if (k.startsWith("RPC_URL_") || k.startsWith("BEACON_URL_")) delete process.env[k];

const mem = new Map<string, string>();
const g = globalThis as any;
let reloads = 0;
g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
g.window = { location: { hostname: "local.instantwallet.io", origin: "https://local.instantwallet.io" } };
g.location = { ...g.window.location, reload: () => void reloads++ };

const route = await import("../app/api/local/noext/route");
const { NextRequest } = await import("next/server");
const posts: any[] = [];
g.fetch = async (u: string, init?: any) => {
  if (init?.method === "POST") posts.push(JSON.parse(init.body));
  const req = new NextRequest("https://local.instantwallet.io" + u, { method: init?.method ?? "GET", headers: { host: "local.instantwallet.io", ...(init?.headers ?? {}) }, body: init?.body });
  return init?.method === "POST" ? route.POST(req) : route.GET(req);
};
const { syncNoExt, noExt } = await import("../lib/local");
const { noExternal, byHand } = await import("../lib/noext");
const fresh = () => new Promise(r => setTimeout(r, 2100)); // lib/noext.ts keeps the file's answer 2 s

let bad = 0;
const ok = (c: boolean, what: string) => (console.log(`${c ? "✓" : "✗"} ${what}`), c || bad++);
const load = async (mountain: boolean) => ((posts.length = 0), (reloads = 0), await syncNoExt(undefined, mountain));

await load(true);
ok(!noExt() && !noExternal() && posts.length === 0 && reloads === 0, "mountain man, no node of your own: stays off, nothing asked");

process.env.RPC_URL_1 = "http://192.168.1.5:8545";
process.env.RPC_URL_8453 = "https://base-mainnet.g.alchemy.com/v2/x";
await load(true);
await fresh();
ok(!!noExternal()?.auto && !byHand() && JSON.stringify(noExt()) === '{"chains":[1]}' && reloads === 1, "mountain man with a node: on by itself, only that network (Alchemy is not a node)");
await load(true);
ok(posts.length === 0 && reloads === 0, "the next page load changes nothing");

await load(false);
await fresh();
ok(!noExternal() && !noExt() && !byHand() && reloads === 1, "finance bro picked: off again (no one set it by hand)");

await load(true);
await fresh();
await syncNoExt(false);
await fresh();
ok(!noExternal() && byHand() && existsSync(join(dir, "no-external.off")), "turned off by hand");
await load(true);
await fresh();
ok(!noExternal() && !noExt() && reloads === 0, "…stays off in mountain man mode");

await syncNoExt(true);
await fresh();
ok(!!noExternal() && !noExternal()?.auto && byHand(), "turned on by hand");
await load(false);
await fresh();
ok(!!noExternal() && !!noExt() && reloads === 0, "…stays on in finance bro mode");

process.env.RPC_URL_100 = "http://192.168.1.5:8546";
await load(false);
await fresh();
ok(Object.keys(noExternal()?.nodes ?? {}).length === 2 && byHand(), "a node added since: taken up, still by hand");

g.window.location.hostname = "instantwallet.io";
posts.length = 0;
await syncNoExt(undefined, true);
ok(posts.length === 0 && !noExt(), "our site: never");

console.log(bad ? `\n${bad} failed` : "\nno external traffic by default ✓");
process.exit(bad ? 1 : 0);
