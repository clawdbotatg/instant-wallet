// Stop loss, end to end on a Base fork: Settings turns standing orders on, the Stop loss app (instant-wallet-apps
// /stop) places a stop in our frame (one card: wrap the ETH, let CoW take it, place the order), lists it, removes it.
// Setup as safe-e2e.mjs, plus NEXT_PUBLIC_APPS_URL=http://localhost:5174 and the apps:   cd ../instant-wallet-apps && npm run dev
//   CHROME=<chromium> node tools/stop-e2e.mjs /tmp/shots
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";

const APP = process.env.APP || "http://localhost:3100";
const APPS = process.env.APPS_ORIGIN || "http://localhost:5174";
const RPC = process.env.RPC || "http://127.0.0.1:8545";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", WETH = "0x4200000000000000000000000000000000000006", RELAYER = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110";
const HANDLER = "0x85a8ca358D388530ad0fB95D0cb89Dd44Fc242c3", COMPOSABLE = "0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74";
const SLOT = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";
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
// 100 USDC (FiatToken keeps balances in slot 9)
cast(`rpc anvil_setStorageAt ${USDC} ${execSync(`cast index address ${safe} 9`, { encoding: "utf8" }).trim()} 0x${(100_000_000n).toString(16).padStart(64, "0")}`);
const allowed = () => num(cast(`call ${WETH} "allowance(address,address)(uint256)" ${safe} ${RELAYER}`));
const weth = () => num(cast(`call ${WETH} "balanceOf(address)(uint256)" ${safe}`));
const handler = () => "0x" + cast(`storage ${safe} ${SLOT}`).slice(-40);
const sign = async what => {
  const b = page.getByRole("button", { name: /^Sign/ }).last();
  await b.waitFor({ timeout: 60000 });
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some(x => /^Sign/.test(x.textContent || "") && !x.disabled), null, { timeout: 60000 });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/stop-${what}.png`, fullPage: true });
  await b.click();
};
const openStop = async () => {
  await page.getByRole("button", { name: "Apps" }).click();
  await page.getByRole("button", { name: /^Stop loss/ }).click();
  let frame;
  for (let i = 0; i < 200 && !frame; i++) {
    frame = page.frames().find(f => f.url().startsWith(`${APPS}/stop`));
    if (!frame) await page.waitForTimeout(100);
  }
  await frame.getByText("If ETH drops to", { exact: true }).waitFor({ timeout: 60000 });
  return frame;
};

// ---- Settings: turn standing orders on
await page.getByRole("button", { name: "Settings" }).click();
const row = page.getByText("Standing orders:");
await row.waitFor({ timeout: 60000 });
await row.scrollIntoViewIfNeeded();
await page.getByRole("button", { name: "Turn on standing orders", exact: true }).click();
await sign("0-turn-on");
for (let i = 0; i < 60 && handler().toLowerCase() !== HANDLER.toLowerCase(); i++) await page.waitForTimeout(1000);
ok(handler().toLowerCase() === HANDLER.toLowerCase(), "standing orders are on");
await page.getByRole("button", { name: "Turn off standing orders", exact: true }).waitFor({ timeout: 60000 });

// ---- the app: sell 0.05 ETH if ETH drops a tenth
await page.goto(`${APP}/`);
await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 30000 });
const frame = await openStop();
await frame.locator("input").nth(0).fill("0.05");
await frame.waitForFunction(() => [...document.querySelectorAll("button")].some(x => x.textContent === "Place stop" && !x.disabled), null, { timeout: 60000 });
await page.screenshot({ path: `${OUT}/stop-1-form.png`, fullPage: true });
await frame.getByRole("button", { name: "Place stop", exact: true }).click();
await sign("2-card");
await frame.getByText("Your stops").waitFor({ timeout: 120000 });
await frame.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/stop-3-placed.png`, fullPage: true });
ok(allowed() === 50000000000000000n && weth() === 50000000000000000n, `stop placed: 0.05 wrapped ETH, CoW may take exactly 0.05 (${weth()}, ${allowed()})`);
ok((await frame.getByRole("button", { name: "Remove", exact: true }).count()) === 1, "the stop is listed, with its ✕");

// ---- remove it
await frame.getByRole("button", { name: "Remove", exact: true }).click();
await sign("4-remove-card");
for (let i = 0; i < 60 && allowed() !== 0n; i++) await page.waitForTimeout(1000);
await page.waitForTimeout(4000);
await page.screenshot({ path: `${OUT}/stop-5-removed.png`, fullPage: true });
ok(allowed() === 0n && weth() === 0n, "removed: nothing approved, the ETH is ETH again");
ok((await frame.getByRole("button", { name: "Remove", exact: true }).count()) === 0, "no stop in the list");

await browser.close();
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
