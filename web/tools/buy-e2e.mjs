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
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
});
let asked = null;
await page.route("https://pay.coinbase.com/**", r => ((asked ??= new URL(r.request().url())), r.fulfill({ contentType: "text/html", body: "Coinbase" })));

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
await page.getByRole("button", { name: "Buy $100 of ETH" }).tap();
await page.waitForURL(/pay\.coinbase\.com/, { timeout: 45000 }).catch(() => {});
if (!asked) await page.screenshot({ path: `${OUT}/buy-fail.png` });
ok(asked?.pathname === "/buy" && !!asked.searchParams.get("sessionToken"), "one tap and the passkey land on Coinbase");
ok(asked?.searchParams.get("presetFiatAmount") === "100", "the dollars picked went along");
ok(ctx.pages().length === 1, "no new tab to be blocked");
await browser.close();
process.exit(fails ? 1 : 0);
