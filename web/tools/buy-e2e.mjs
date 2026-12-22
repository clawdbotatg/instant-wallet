// Buy, through the real UI with a virtual passkey: one tap and the passkey end on Coinbase's page, with the coin and
// the dollars that were picked. Buys nothing. Needs the CDP_API_KEY_* keys in web/.env.local.
//   RELAY_KV_URL= RELAY_KV_TOKEN= npx next dev -p 3178 &
//   CHROME=<chrome> node tools/buy-e2e.mjs /tmp/shots
import { chromium } from "playwright-core";

const APP = process.env.APP || "http://localhost:3178";
const OUT = process.argv[2] || "/tmp";
let fails = 0;
const ok = (c, m) => (console.log(`${c ? "PASS" : "FAIL"} ${m}`), c || fails++);

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
const page = await ctx.newPage();
page.setDefaultTimeout(10000);
page.on("pageerror", e => console.log("pageerror", e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
const AUTH = { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true };
const { authenticatorId: mine } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: AUTH });
let asked = null;
await ctx.route("https://pay.coinbase.com/**", r => ((asked ??= new URL(r.request().url())), r.fulfill({ contentType: "text/html", body: "Coinbase" })));

await page.goto(`${APP}/`, { timeout: 90000 });
await page.getByText("Create wallet").tap();
await page.getByRole("button", { name: "Buy" }).waitFor({ timeout: 60000 });
ok(!(await page.getByRole("button", { name: "Receive", exact: true }).count()), "Home has Buy, no Receive button");
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/buy-home.png` });
await page.getByRole("button", { name: "Buy" }).tap();
await page.getByRole("button", { name: "Send in crypto instead" }).tap();
ok(await page.getByText("Send in crypto instead").waitFor({ state: "detached" }).then(() => page.locator("svg, canvas, img").first().isVisible()), "Send in crypto instead leaves Buy");
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/buy-receive.png` });
await page.reload();
await page.getByRole("button", { name: "Buy" }).tap();
await page.locator("button.pill", { hasText: /ETH$/ }).last().tap();
await page.getByRole("button", { name: "$100", exact: true }).tap();
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/buy-sheet.png` });
const opened = ctx.waitForEvent("page");
ctx.on("page", async w => {
  // a virtual passkey belongs to one page: the new window gets one with the same key
  const c = await ctx.newCDPSession(w);
  await c.send("WebAuthn.enable");
  const { authenticatorId } = await c.send("WebAuthn.addVirtualAuthenticator", { options: AUTH });
  for (const credential of (await cdp.send("WebAuthn.getCredentials", { authenticatorId: mine })).credentials) await c.send("WebAuthn.addCredential", { authenticatorId, credential });
});
await page.getByRole("button", { name: "Buy $100 of ETH" }).tap();
const win = await opened;
win.on("pageerror", e => console.log("window pageerror", e.message));
await win.waitForURL(/pay\.coinbase\.com/, { timeout: 8000 }).catch(async () => {
  await win.screenshot({ path: `${OUT}/buy-window.png` });
  await win.getByRole("button", { name: /Buy/ }).tap(); // the passkey asked before this test's key was in: once more
  await win.waitForURL(/pay\.coinbase\.com/, { timeout: 20000 }).catch(() => {});
});
if (!asked) await page.screenshot({ path: `${OUT}/buy-fail.png` });
ok(asked?.pathname === "/buy" && !!asked.searchParams.get("sessionToken"), "one tap and the passkey land on Coinbase");
ok(asked?.searchParams.get("presetFiatAmount") === "100", "the dollars picked went along");
ok(page.url().startsWith(APP) && (await page.getByText("Apps", { exact: true }).isVisible()), "the wallet is still there behind it, on Home");
const closed = win.waitForEvent("close", { timeout: 10000 }).then(() => true, () => false);
await win.goto(`${APP}/buy?done=1`).catch(() => {});
ok((await closed) || (await win.getByText("Open my wallet").isVisible()), "Coinbase's way back closes the window, or leads to the wallet");
console.log("closed itself:", win.isClosed());
await browser.close();
process.exit(fails ? 1 : 0);
