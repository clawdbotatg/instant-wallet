// Home's card "Show <name> in other apps" (docs/CARDS.md), through the real screens on an Ethereum fork: it shows with
// the fee on its button, Reject keeps it, ✕ hides it (3 days, then for good), Set onchain signs and the chain has the
// name; not shown with no money, or when the chain has the name already.
//   anvil --fork-url <eth rpc> --port 8545 &
//   node tools/cards-e2e.mjs proxy &      8546 → anvil, with a real tip (anvil's is always 1 gwei: the fee is over $1 then)
//   NEXT_PUBLIC_CHAINS=1 MAINNET_RPC_URL=http://127.0.0.1:8546 LOCAL_TOKENS_ONLY=1 LOCAL_TOKENS=0xA0b8…eB48
//     RELAY_KV_URL= RELAY_KV_TOKEN= NAME_SIGNER_KEY=<anvil key 1> RELAYER_PRIVATE_KEY=<anvil key 0> npx next dev -p 3100 &
//   CHROME=<chromium> node tools/cards-e2e.mjs /tmp/shots            PART=send | hide | says: a third (run them side by side)
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { createServer } from "node:http";

const PART = process.env.PART; // send: sign it. hide: no money, Reject, the ✕. says: a big fee, and what Ethereum says already
const APP = process.env.APP || "http://localhost:3100";
const RPC = process.env.RPC || "http://127.0.0.1:8545";
const OUT = process.argv[2] || "/tmp";
const REG = "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e";
if (process.argv[2] === "proxy") {
  const ask = b => fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then(r => r.json());
  await ask({ jsonrpc: "2.0", id: 1, method: "anvil_setNextBlockBaseFeePerGas", params: ["0x5f5e100"] }); // 0.1 gwei
  await ask({ jsonrpc: "2.0", id: 1, method: "anvil_mine", params: ["0x1"] });
  const tip = { eth_maxPriorityFeePerGas: "0x989680", eth_gasPrice: "0x7270e00" }; // 0.01 and 0.12 gwei
  createServer(async (q, r) => {
    let t = "";
    for await (const c of q) t += c;
    const b = JSON.parse(t);
    const one = x => (tip[x.method] ? { jsonrpc: "2.0", id: x.id, result: tip[x.method] } : ask(x));
    r.setHeader("content-type", "application/json");
    r.end(JSON.stringify(Array.isArray(b) ? await Promise.all(b.map(one)) : await one(b)));
  }).listen(process.env.PORT || 8546);
  await new Promise(() => {});
}
const cast = a => execSync(`cast ${a}`, { encoding: "utf8" }).trim();
let fails = 0;
const ok = (c, m) => {
  console.log(`${c ? "PASS" : "FAIL"} ${m}`);
  if (!c) fails++;
};
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
ctx.setDefaultNavigationTimeout(60000);
ctx.setDefaultTimeout(20000);
const page = await ctx.newPage();
page.on("pageerror", e => console.log("pageerror", e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
});
await page.goto(`${APP}/`);
await page.getByText("Create wallet").tap();
const home = () => page.getByText("Deposit", { exact: true }).waitFor({ timeout: 25000 });
await home();
const safe = (await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")))).address;

// a name, through the pencil
const label = `card-${Math.random().toString(36).slice(2, 7)}`, name = `${label}.inst.eth`;
const add = page.getByRole("button", { name: "Add a name" });
for (let i = 0; i < 5 && !(await add.isVisible()); i++) {
  // a dev server may reload the page under the first tap
  await page.locator(".pill.me").tap();
  await add.waitFor({ timeout: 4000 }).catch(() => {});
}
await add.tap();
await page.getByPlaceholder("name", { exact: true }).fill(label);
await page.locator("form .btn-green:not([disabled])").waitFor({ timeout: 20000 });
await page.getByRole("button", { name: "Save" }).tap();
await page.getByRole("button", { name: `Rename ${name}` }).waitFor({ timeout: 20000 });
const card = page.locator(".home-card");
const reload = async () => {
  await page.goto(`${APP}/`);
  await home();
};
if ((!PART || PART === "hide")) {
  await reload();
  await page.waitForTimeout(8000);
  ok((await card.count()) === 0, "no money: no card");
}

cast(`rpc anvil_setBalance ${safe} 0x16345785D8A0000 --rpc-url ${RPC}`);
await reload();
const t0 = Date.now();
await card.waitFor({ timeout: 25000 });
// "no card" is checked after twice the time a card takes to show here
const settle = Math.max(3000, 2 * (Date.now() - t0));
console.log(`a card takes ${Date.now() - t0} ms`);
const words = (await card.innerText()).replace(/\s+/g, " ");
console.log("card:", words);
ok(words.includes(`Show ${name} in other apps`) && /Set onchain ~\$\d+\.\d\d/.test(words), "the card has the name, and the fee on its button");
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/c1-card.png` });

const go = card.getByRole("button", { name: /Set onchain/ });
const sign = page.getByRole("button", { name: "Sign", exact: true });
if ((!PART || PART === "hide")) {
await go.tap();
await sign.waitFor({ timeout: 25000 });
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/c2-sign.png` });
await page.getByRole("button", { name: "Reject" }).tap();
await page.waitForTimeout(1000);
ok(await card.isVisible(), "Reject: the card stays");

}
const no = card.getByRole("button", { name: "No thanks" });
const key = `iws.card.onchain.${safe.toLowerCase()}.${name}`;
const older = d => page.evaluate(([k, ms]) => localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k)), at: Date.now() - ms })), [key, d * 86400000]);
if ((!PART || PART === "hide")) {
await no.tap();
const later = page.getByRole("button", { name: "Changed your mind? Apps → ENS" });
ok((await go.count()) === 0 && (await later.isVisible()), "✕: gone, and where to find it later");
await page.waitForTimeout(3000);
await page.screenshot({ path: `${OUT}/c4-later.png` });
await later.waitFor({ state: "detached", timeout: 8000 });
ok((await card.count()) === 0, "that goes too, by itself");
await older(2);
await reload();
await page.waitForTimeout(settle);
ok((await card.count()) === 0, "2 days later: still gone");
await older(4);
await reload();
await card.waitFor({ timeout: 25000 });
ok(true, "4 days later: back");
await no.tap();
await later.tap();
const src = await page.locator("iframe[title=ENS]").getAttribute("src", { timeout: 20000 });
ok(src?.endsWith(`/ens?name=${name}`), `a tap opens the ENS app, told the name: ${src}`);
await older(400);
await reload();
await page.waitForTimeout(settle);
ok((await card.count()) === 0, "a second ✕: gone for good");
}
if (!PART || PART === "send") {
await page.evaluate(k => localStorage.removeItem(k), key);
await reload();
await card.waitFor({ timeout: 25000 });
await go.tap();
await sign.waitFor({ timeout: 25000 });
await sign.tap();
const node = cast(`namehash ${safe.slice(2).toLowerCase()}.addr.reverse`);
let got = "";
for (let i = 0; i < 60 && !got.includes(name); i++) {
  await page.waitForTimeout(1000);
  try {
    got = cast(`call ${cast(`call ${REG} "resolver(bytes32)(address)" ${node} --rpc-url ${RPC}`)} "name(bytes32)(string)" ${node} --rpc-url ${RPC}`);
  } catch {}
}
ok(got.includes(name), `on chain: ${got}`);
await page.waitForTimeout(4000);
ok((await card.count()) === 0, "sent: the card is gone");
await page.screenshot({ path: `${OUT}/c3-after.png` });
}
if (!PART || PART === "says") {
// what Ethereum says already, answered by hand (a fork's name isn't in the live gateway)
await page.route("**/api/safe/relay?*", async r => {
  const q = await r.fetch(), j = await q.json();
  await r.fulfill({ response: q, json: { ...j, feeUsdc: "1010000" } });
});
await page.evaluate(k => localStorage.removeItem(k), key);
await page.route("**/api/names?address=*onchain=1", r => r.fulfill({ json: { onchain: null, name, names: [name] } }));
await reload();
await page.waitForTimeout(settle);
ok((await card.count()) === 0, "a fee of $1.01: no card");
await page.unroute("**/api/safe/relay?*");
await page.unroute("**/api/names?address=*onchain=1");
for (const [onchain, shown, say] of [[name, false, "already this name: no card"], ["old.inst.eth", true, "renamed since: the card is back"], ["me.eth", false, "an ENS name of its own: no card"]]) {
  await page.route("**/api/names?address=*onchain=1", r => r.fulfill({ json: { onchain, name, names: [name] } }));
  await page.evaluate(k => localStorage.removeItem(k), key);
  await reload();
  if (shown) await card.waitFor({ timeout: 25000 }).catch(() => {});
  else await page.waitForTimeout(settle);
  ok((await card.count()) === (shown ? 1 : 0), say);
  await page.unroute("**/api/names?address=*onchain=1");
}
}
await browser.close();
console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
