// Allowance, end to end on a Base fork, two wallets in two browsers: Settings turns allowances on (Safe's
// AllowanceModule), the Allowance app (instant-wallet-apps /allowance) gives the other wallet 20 USDC a week, the
// other wallet takes it from its own Allowance app, the giver ends it.
// Setup as safe-e2e.mjs, plus NEXT_PUBLIC_APPS_URL=http://localhost:5174 and the apps:   cd ../instant-wallet-apps && npm run dev
//   CHROME=<chromium> node tools/allowance-e2e.mjs /tmp/shots
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";

const APP = process.env.APP || "http://localhost:3100";
const APPS = process.env.APPS_ORIGIN || "http://localhost:5174";
const RPC = process.env.RPC || "http://127.0.0.1:8545";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", MODULE = "0xCFbFaC74C26F8647cBDb8c5caf80BB5b32E43134";
const OUT = process.argv[2] || "/tmp";
const cast = a => execSync(`cast ${a} --rpc-url ${RPC}`, { encoding: "utf8" }).trim();
const num = s => BigInt(s.split(" ")[0]);
let fails = 0;
const ok = (c, m) => (console.log(`${c ? "PASS" : "FAIL"} ${m}`), c || fails++);
const usdc = a => num(cast(`call ${USDC} "balanceOf(address)(uint256)" ${a}`));
const given = (from, to) => cast(`call ${MODULE} "getTokenAllowance(address,address,address)(uint256[5])" ${from} ${to} ${USDC}`).replace(/[\[\]]/g, "").split(",").map(x => num(x.trim()));

const browser = await chromium.launch({ executablePath: process.env.CHROME });
/** A new wallet in its own browser, with some ETH and `dollars` of USDC. */
async function wallet(dollars) {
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
  cast(`rpc anvil_setStorageAt ${USDC} ${execSync(`cast index address ${safe} 9`, { encoding: "utf8" }).trim()} 0x${(BigInt(dollars) * 1_000_000n).toString(16).padStart(64, "0")}`);
  const sign = async what => {
    const b = page.getByRole("button", { name: /^Sign/ }).last();
    await b.waitFor({ timeout: 60000 });
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some(x => /^Sign/.test(x.textContent || "") && !x.disabled), null, { timeout: 60000 });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${OUT}/allowance-${what}.png`, fullPage: true });
    await b.click();
  };
  const open = async () => {
    await page.goto(`${APP}/`);
    await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 30000 });
    await page.getByRole("button", { name: "Apps" }).click();
    await page.getByRole("button", { name: /^Allowance/ }).click();
    let frame;
    for (let i = 0; i < 200 && !frame; i++) {
      frame = page.frames().find(f => f.url().startsWith(`${APPS}/allowance`));
      if (!frame) await page.waitForTimeout(100);
    }
    await frame.getByText("Let this wallet take", { exact: true }).waitFor({ timeout: 60000 });
    return frame;
  };
  return { page, safe, sign, open };
}
const until = async fn => {
  for (let i = 0; i < 90; i++) {
    if (fn()) return true;
    await new Promise(r => setTimeout(r, 1000));
  }
  return false;
};

const A = await wallet(100), B = await wallet(10);

// ---- the giver: the app says where to turn it on; Settings turns it on
let f = await A.open();
await f.getByText("Turn on allowances in the wallet's Settings first.").waitFor({ timeout: 30000 });
ok(true, "off: the app says where to turn it on");
await A.page.goto(`${APP}/`);
await A.page.getByText("Deposit", { exact: true }).waitFor({ timeout: 30000 });
await A.page.getByRole("button", { name: "Settings" }).click();
const on = A.page.getByRole("button", { name: "Turn on allowances", exact: true });
await on.waitFor({ timeout: 60000 });
await on.scrollIntoViewIfNeeded();
await A.page.screenshot({ path: `${OUT}/allowance-0-settings.png` });
await on.click();
await A.sign("1-turn-on");
ok(await until(() => { try { return cast(`call ${A.safe} "isModuleEnabled(address)(bool)" ${MODULE}`) === "true"; } catch { return false; } }), "Settings turned Safe's allowance module on");
await A.page.getByRole("button", { name: "Turn off allowances", exact: true }).waitFor({ timeout: 60000 });
ok((await A.page.getByText(/add-on|didn't put/i).count()) === 0, "the wallet doesn't call the module a stranger");

// ---- give 20 USDC a week
f = await A.open();
await f.locator("input").nth(0).fill(B.safe);
await f.locator("input").nth(1).fill("20");
await f.waitForFunction(() => [...document.querySelectorAll("button")].some(x => x.textContent === "Give allowance" && !x.disabled), null, { timeout: 60000 });
await A.page.screenshot({ path: `${OUT}/allowance-2-form.png`, fullPage: true });
await f.getByRole("button", { name: "Give allowance", exact: true }).click();
await A.sign("3-give-card");
await f.getByText("You give").waitFor({ timeout: 120000 });
await f.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await A.page.waitForTimeout(1200);
await A.page.screenshot({ path: `${OUT}/allowance-4-given.png`, fullPage: true });
let g = given(A.safe, B.safe);
ok(g[0] === 20_000_000n && g[2] === 10080n, `given: 20 USDC a week (${g[0]}, every ${g[2]} min)`);

// ---- the other wallet takes it
f = await B.open();
await f.getByRole("button", { name: "Take", exact: true }).click();
await f.locator("input").nth(0).fill(A.safe);
const take = f.getByRole("button", { name: "Take 20 USDC", exact: true });
await take.waitFor({ timeout: 60000 });
await B.page.screenshot({ path: `${OUT}/allowance-5-take.png`, fullPage: true });
const b0 = usdc(B.safe), a0 = usdc(A.safe);
await take.click();
await B.sign("6-take-card");
ok(await until(() => usdc(A.safe) === a0 - 20_000_000n), `the giver's wallet paid 20 USDC`);
ok(usdc(B.safe) > b0 + 18_000_000n, `the other wallet got it (less its own fee): +${Number(usdc(B.safe) - b0) / 1e6}`);
g = given(A.safe, B.safe);
ok(g[1] === 20_000_000n, "the module counts 20 spent this week");
await B.page.waitForTimeout(4000);
await B.page.screenshot({ path: `${OUT}/allowance-7-taken.png`, fullPage: true });
ok((await f.getByRole("button", { name: /^Take \d/ }).isDisabled().catch(() => true)), "nothing left to take");

// ---- the giver ends it
f = await A.open();
await f.getByText("You give").waitFor({ timeout: 60000 });
await f.getByRole("button", { name: "End", exact: true }).click();
await A.sign("8-end-card");
ok(await until(() => given(A.safe, B.safe)[0] === 0n), "ended: the allowance is 0");

await browser.close();
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
