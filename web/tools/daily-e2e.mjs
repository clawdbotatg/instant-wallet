// Standing orders, end to end on a Base fork: the wallet turns them on from over the app (its own change: a new fallback
// handler, ComposableCoW as the checker of CoW orders), the Daily app (instant-wallet-apps /daily) starts a plan in
// our frame (one card: let CoW take the total, place the order), lists it, and stops it.
// Setup as safe-e2e.mjs, plus NEXT_PUBLIC_APPS_URL=http://localhost:5174 and the apps:   cd ../instant-wallet-apps && npm run dev
//   CHROME=<chromium> node tools/daily-e2e.mjs /tmp/shots
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";

const APP = process.env.APP || "http://localhost:3100";
const APPS = process.env.APPS_ORIGIN || "http://localhost:5174";
const RPC = process.env.RPC || "http://127.0.0.1:8545";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", RELAYER = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110";
const HANDLER = "0x85a8ca358D388530ad0fB95D0cb89Dd44Fc242c3", COMPOSABLE = "0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74";
const SLOT = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5"; // keccak256("fallback_manager.handler.address"): Safe's storage slot, not a key. gitleaks:allow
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
const allowed = () => num(cast(`call ${USDC} "allowance(address,address)(uint256)" ${safe} ${RELAYER}`));
const handler = () => "0x" + cast(`storage ${safe} ${SLOT}`).slice(-40);
const sign = async what => {
  const b = page.getByRole("button", { name: /^Sign/ }).last();
  await b.waitFor({ timeout: 60000 });
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some(x => /^Sign/.test(x.textContent || "") && !x.disabled), null, { timeout: 60000 });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/daily-${what}.png`, fullPage: true });
  await b.click();
};
const openDaily = async () => {
  await page.getByRole("button", { name: "Apps" }).click();
  await page.getByRole("button", { name: /^Daily/ }).click();
  let frame;
  for (let i = 0; i < 200 && !frame; i++) {
    frame = page.frames().find(f => f.url().startsWith(`${APPS}/daily`));
    if (!frame) await page.waitForTimeout(100);
  }
  await frame.getByText("Spend each time", { exact: true }).waitFor({ timeout: 60000 });
  return frame;
};

// ---- the app before the wallet's change: it can't start, and the wallet offers the change over it
let frame = await openDaily();
await frame.getByText("Turn on standing orders.").waitFor({ timeout: 30000 });
await frame.locator("input").nth(0).fill("5");
await frame.locator("input").nth(1).fill("3");
await page.waitForTimeout(800);
await page.screenshot({ path: `${OUT}/daily-0-off.png`, fullPage: true });
ok(await frame.getByRole("button", { name: "Start", exact: true }).isDisabled(), "off: the app says so and Start is off");
await page.getByRole("button", { name: "Turn on standing orders", exact: true }).click();
await sign("2-turn-on");
for (let i = 0; i < 60 && handler().toLowerCase() !== HANDLER.toLowerCase(); i++) await page.waitForTimeout(1000);
ok(handler().toLowerCase() === HANDLER.toLowerCase(), `the wallet is on the ExtensibleFallbackHandler (${handler()})`);
const domain = cast(`call 0x9008D19f58AAbD9eD0D60971565AA8510560ab41 "domainSeparator()(bytes32)"`);
ok(cast(`call ${HANDLER} "domainVerifiers(address,bytes32)(address)" ${safe} ${domain}`).toLowerCase() === COMPOSABLE.toLowerCase(), "ComposableCoW checks its CoW orders");
await page.getByText("This app needs standing orders").waitFor({ state: "detached", timeout: 90000 });
ok(true, "the wallet's offer over the app is gone");

// ---- the app: 5 USDC of ETH every day, 3 times (it sees the change by itself)
await frame.locator("input").nth(0).fill("5");
await frame.locator("input").nth(1).fill("3");
const go = frame.getByRole("button", { name: "Start", exact: true });
await frame.waitForFunction(() => [...document.querySelectorAll("button")].some(x => x.textContent === "Start" && !x.disabled), null, { timeout: 60000 });
await page.screenshot({ path: `${OUT}/daily-4-form.png`, fullPage: true });
await go.click();
await sign("5-card");
await frame.getByText("Your plans").waitFor({ timeout: 120000 });
await frame.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/daily-6-started.png`, fullPage: true });
ok(allowed() === 15_000_000n, `plan started: CoW may take exactly 15 USDC (${allowed()})`);
ok((await frame.getByRole("button", { name: "Stop", exact: true }).count()) === 1 && (await frame.getByText("0 of 3").count()) === 1, "the plan is listed: 0 of 3, with its ✕");

// ---- stop it
await frame.getByRole("button", { name: "Stop", exact: true }).click();
await sign("7-stop-card");
for (let i = 0; i < 60 && allowed() !== 0n; i++) await page.waitForTimeout(1000);
await page.waitForTimeout(4000);
await page.screenshot({ path: `${OUT}/daily-8-stopped.png`, fullPage: true });
ok(allowed() === 0n, "stopped: nothing approved");
ok((await frame.getByRole("button", { name: "Stop", exact: true }).count()) === 0, "no plan in the list");

// ---- off is in Revoke
await page.goto(`${APP}/`);
await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 30000 });
await page.getByRole("button", { name: "Apps" }).click();
await page.getByRole("button", { name: /^Revoke/ }).click();
const off = page.getByRole("button", { name: "Turn off standing orders", exact: true });
await off.waitFor({ timeout: 60000 });
await page.screenshot({ path: `${OUT}/daily-9-revoke.png`, fullPage: true });
await off.click();
await sign("10-turn-off");
for (let i = 0; i < 60 && handler().toLowerCase() === HANDLER.toLowerCase(); i++) await page.waitForTimeout(1000);
ok(handler().toLowerCase() === "0x3efcbb83a4a7afcb4f68d501e2c2203a38be77f4", `Revoke turned them off: back on the first handler (${handler()})`);

await browser.close();
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
