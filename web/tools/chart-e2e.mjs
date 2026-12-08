// A coin's price on Home and its chart over Send and Swap (Austin 12-07). A new wallet in a headless browser, its
// coins made up (the page's /api/portfolio is answered here); the prices' history is the real one, from the local
// server's /api/chart (needs ALCHEMY_API_KEY).
//   npx next dev -p 3111   then   CHROME=<chromium> APP=http://localhost:3111 node tools/chart-e2e.mjs /tmp/shots
import { chromium } from "playwright-core";

const APP = process.env.APP || "http://localhost:3111";
const OUT = process.argv[2] || "/tmp";
let fails = 0;
const ok = (c, m) => (console.log(`${c ? "PASS" : "FAIL"} ${m}`), c || fails++);
const ETH = "0x0000000000000000000000000000000000000000";
const coin = (chainId, asset, symbol, name, decimals, formatted, price) => ({ chainId, asset, symbol, name, decimals, balance: String(BigInt(Math.round(Number(formatted) * 1e6)) * 10n ** BigInt(decimals - 6)), formatted, price, usd: price === null ? null : Number(formatted) * price });

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });
const page = await ctx.newPage();
page.on("pageerror", e => console.log("pageerror", e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
const live = await fetch(`${APP}/api/price?chain=1`).then(r => r.json());
const assets = [
  coin(8453, ETH, "ETH", "Ether", 18, "0.25", live.usd),
  coin(8453, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "USDC", "USD Coin", 6, "120", 1),
  coin(1, ETH, "ETH", "Ether", 18, "0.05", live.usd),
  coin(8453, "0x1111111111111111111111111111111111111111", "NOPE", "No history", 18, "5", 2),
];
await page.route("**/api/portfolio*", r => r.fulfill({ json: { totalUsd: assets.reduce((t, a) => t + (a.usd ?? 0), 0), assets } }));
await page.goto(`${APP}/`);
await page.getByText("Create wallet").click();
await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 60000 });

// Home: the price small under the name, the day's move beside it
const row = page.locator(".asset").first();
await row.locator(".change").waitFor({ timeout: 30000 });
const fine = (await row.locator(".coin-price").innerText()).trim();
ok(/^\$[\d,]+\.\d\d [+−]?\d+\.\d\d%$/.test(fine), `ETH's row says its price and the day's move beside its name: "${fine}"`);
ok((await row.locator(".sym").first().innerText()).startsWith("ETH"), "the price is on the name's line");
ok((await row.locator(".coin-price").evaluate(e => getComputedStyle(e).fontSize + getComputedStyle(e).fontWeight)) === "14px400", "the price is fine print, not the size of the balance");
const rows = (await page.locator(".asset .coin-price").allInnerTexts()).map(t => t.trim());
ok(rows.includes("$2.00"), "a coin with no history has its price and no move");
await page.screenshot({ path: `${OUT}/chart-0-home.png` });

// a tap on a coin: its chart over Send
await row.tap();
await page.locator(".coin-chart svg").waitFor({ timeout: 30000 });
ok((await page.locator(".coin-chart").evaluate(e => e.compareDocumentPosition(document.querySelector(".send-or-swap")) & 4)) === 4, "the chart is above Send / Swap");
const head = () => page.locator(".coin-chart > .row").innerText();
ok(/^\$[\d,]+\.\d\d\s+[+−]?\d+\.\d\d%$/.test(await head()), `the chart says the price and the move: "${(await head()).replace(/\s+/g, " ")}"`);
ok((await head()).split(/\s+/)[1] === fine.split(" ").pop(), "the chart's day is the row's day");
ok((await page.locator(".send-or-swap .pill").evaluateAll(l => l.every(e => getComputedStyle(e).backgroundImage.includes("gradient")))), "Send / Swap are dark gray");
ok((await page.locator(".send-or-swap .pill.on .led").evaluate(e => getComputedStyle(e).boxShadow.includes("rgb(34, 196, 82)"))) && (await page.locator(".send-or-swap .pill:not(.on) .led").evaluate(e => !getComputedStyle(e).boxShadow.includes("rgb(34, 196, 82)"))), "only the one you are on has its light lit");
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/chart-1-send.png` });
// a month's ask fails twice (Austin 12-07: it came back empty once and the chart sat blank): asked again, then drawn
let monthFails = 2;
await page.route("**/api/chart?*range=m", r => (monthFails-- > 0 ? r.fulfill({ status: 503, json: { error: "Couldn't get it. Try again." } }) : r.continue()));
for (const r of ["1W", "1M", "1Y"]) {
  const was = await page.locator(".coin-chart svg path").last().getAttribute("d");
  await page.getByRole("button", { name: r, exact: true }).tap();
  await page.waitForFunction(w => (d => d && d !== w)(document.querySelector(".coin-chart svg path:last-child")?.getAttribute("d")), was, { timeout: 30000 });
  ok(r !== "1M" || monthFails < 0, `${r} draws another line${r === "1M" ? " after two failed asks" : ""}`);
}
await page.screenshot({ path: `${OUT}/chart-2-year.png` });
// a finger on the line reads that time's price
const box = await page.locator(".coin-chart-line").boundingBox();
await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
await page.locator(".coin-chart-dot").waitFor({ timeout: 5000 });
ok(/ · /.test(await head()), `a point on the line says when: "${(await head()).replace(/\s+/g, " ")}"`);
await page.screenshot({ path: `${OUT}/chart-3-point.png` });
// Swap keeps the chart
await page.getByRole("button", { name: "Swap", exact: true }).tap();
await page.locator(".swap .coin-chart svg").waitFor({ timeout: 30000 });
ok(true, "Swap has the same coin's chart");
await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}/chart-4-swap.png` });
// the Send button at the bottom of Home: no chart. And a reload asks the price server for nothing it was just told:
// the device kept the day's move and the lines
const asks = [];
page.on("request", r => r.url().includes("/api/chart") && asks.push(r.url()));
await page.goto(`${APP}/`);
await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 60000 });
await page.locator(".asset").first().locator(".change").waitFor({ timeout: 10000 });
await page.locator(".asset").first().tap();
await page.locator(".coin-chart svg").waitFor({ timeout: 10000 });
await page.getByRole("button", { name: "1Y", exact: true }).tap();
await page.waitForTimeout(1500);
ok((await page.locator(".coin-chart svg").count()) === 1 && asks.length === 0, `after a reload the move and the lines come from the device: ${asks.length} asks`);
await page.goto(`${APP}/`);
await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 60000 });
await page.getByRole("button", { name: "Send or scan" }).tap();
await page.waitForTimeout(1500);
ok((await page.locator(".coin-chart").count()) === 0, "Send opened from its own button has no chart");
// a coin with no history: Send as before
await page.goto(`${APP}/`);
await page.locator(".asset", { hasText: "NOPE" }).tap();
await page.locator(".send-or-swap").waitFor({ timeout: 30000 });
await page.waitForTimeout(2500);
ok((await page.locator(".coin-chart").count()) === 0, "a coin with no history draws no chart");
await browser.close();
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
