// The store refusing (12-08: its plan's requests ran out): a relayed send says so in our words, never the store's;
// reads are not refused; and a read route does not ask the refusing store again on every call.
//   npx tsx --conditions=react-server tools/store-down-check.mts
import { createServer } from "node:http";
let asked = 0;
const srv = createServer((_, res) => (asked++, res.end(JSON.stringify({ error: "ERR max requests limit exceeded. Limit: 500000, Usage: 500000." })))).listen(0);
process.env.RELAY_KV_URL = `http://127.0.0.1:${(srv.address() as any).port}`;
process.env.RELAY_KV_TOKEN = "x";
delete process.env.OPS_TELEGRAM_CHAT;
const err = console.error;
console.error = () => {};
const L: any = await import("../lib/limit");
const G: any = await import("../lib/safe/relayGuard");
const R: any = await import("../lib/rpcWatch");
let bad = 0;
const ok = (c: boolean, m: string) => (console.log((c ? "PASS " : "FAIL ") + m), c || bad++);
const req = new Request("https://x/", { headers: { "x-forwarded-for": "1.1.1.1" } });

const e: any = await G.once("t", 60).then(() => null, (x: any) => x);
ok(e instanceof G.RelayRefused && e.status === 503 && e.message === "The relay is down. Try again later.", `the relay says it is down (${e?.message})`);
ok(!/kv|ERR|limit|upstash/i.test(String(e?.message)), "and none of the store's own words");

asked = 0;
let refused = 0;
for (let i = 0; i < 200; i++) if (await L.tooMany(req, "price", 1200, 3600)) refused++;
ok(refused === 0 && asked === 1, `200 reads: none refused, the store asked once (${asked})`);
asked = 0;
let no = 0;
for (let i = 0; i < 200; i++) if (await R.rpcCheck(req, ["eth_call"])) no++;
ok(no === 0 && asked <= 2, `200 chain reads: none refused, the store asked ${asked} times (the limits, the counts)`);
console.error = err;
srv.close();
process.exit(bad ? 1 : 0);
