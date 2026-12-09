// The Ladder app (instant-wallet-apps /ladder) in our frame, on a Base fork: place 2 steps (one card: wrap, let CoW
// take the total, 2 orders on), see them listed, remove one. The orders are announced to CoW's real API for a wallet
// that only exists on the fork: they wait there, switched on nowhere, and expire.
// Setup as safe-e2e.mjs, plus NEXT_PUBLIC_APPS_URL=http://localhost:5174 and the apps:   cd ../instant-wallet-apps && npm run dev
//   CHROME=<chromium> node tools/ladder-e2e.mjs /tmp/shots
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";

const APP = process.env.APP || "http://localhost:3100";
const APPS = process.env.APPS_ORIGIN || "http://localhost:5174";
const RPC = process.env.RPC || "http://127.0.0.1:8545";
const WETH = "0x4200000000000000000000000000000000000006", RELAYER = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110";
const OUT = process.argv[2] || "/tmp";
const cast = a => execSync(`cast ${a} --rpc-url ${RPC}`, { encoding: "utf8" }).trim();
const num = s => BigInt(s.split(" ")[0]);
let fails = 0;
const ok = (c, m) => (console.log(`${c ? "PASS" : "FAIL"} ${m}`), c || fails++);

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
page.on("pageerror", e => console.log("pageerror", e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await page.goto(`${APP}/`);
await page.getByText("Create wallet").click();
await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 30000 });
const safe = (await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")))).address;
cast(`rpc anvil_setBalance ${safe} 0x6F05B59D3B20000`); // 0.5 ETH
const weth = () => num(cast(`call ${WETH} "balanceOf(address)(uint256)" ${safe}`));
const allowed = () => num(cast(`call ${WETH} "allowance(address,address)(uint256)" ${safe} ${RELAYER}`));

await page.getByRole("button", { name: "Apps" }).click();
await page.screenshot({ path: `${OUT}/ladder-0-apps.png` });
await page.getByRole("button", { name: /^Ladder/ }).click();
let frame;
for (let i = 0; i < 200 && !frame; i++) {
  frame = page.frames().find(f => f.url().startsWith(`${APPS}/ladder`));
  if (!frame) await page.waitForTimeout(100);
}
await frame.getByText("Each step", { exact: true }).waitFor({ timeout: 60000 });
await frame.locator("input").nth(0).fill("0.01");
await frame.locator("input").nth(3).fill("2");
await frame.getByRole("button", { name: "Place 2 steps" }).waitFor({ timeout: 30000 });
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/ladder-1-form.png`, fullPage: true });
const sign = async what => {
  const b = page.getByRole("button", { name: /^Sign/ }).last();
  await b.waitFor({ timeout: 60000 });
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some(x => /^Sign/.test(x.textContent || "") && !x.disabled), null, { timeout: 60000 });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/ladder-${what}.png`, fullPage: true });
  await b.click();
};
await frame.getByRole("button", { name: "Place 2 steps" }).click();
await sign("2-card");
await frame.getByText("Your steps").waitFor({ timeout: 120000 });
await frame.getByText("Your steps").scrollIntoViewIfNeeded();
await frame.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/ladder-3-placed.png`, fullPage: true });
ok(weth() === 20000000000000000n && allowed() === 20000000000000000n, `2 steps placed: 0.02 wrapped ETH, CoW may take 0.02 (${weth()}, ${allowed()})`);
ok((await frame.getByRole("button", { name: "Remove", exact: true }).count()) === 2, "both steps listed, each with its ✕");

await frame.getByRole("button", { name: "Remove", exact: true }).first().click();
await sign("4-remove-card");
await page.waitForFunction(() => true, null, { timeout: 1000 });
for (let i = 0; i < 60 && allowed() !== 10000000000000000n; i++) await page.waitForTimeout(1000);
await page.waitForTimeout(4000);
await page.screenshot({ path: `${OUT}/ladder-5-removed.png`, fullPage: true });
ok(weth() === 10000000000000000n && allowed() === 10000000000000000n, `one removed: 0.01 wrapped ETH left, CoW may take 0.01 (${weth()}, ${allowed()})`);
ok((await frame.getByRole("button", { name: "Remove", exact: true }).count()) === 1, "one step left in the list");

await browser.close();
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
