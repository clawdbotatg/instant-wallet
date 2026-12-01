// The Swap screen through CoW (lib/safe/cow.ts), LIVE on Base with real cents and a virtual passkey: ETH -> USDC
// through the relay (sets the wallet up), then USDC -> ETH through CoW with the wallet's ETH at dust.
// The funder (~/.instant-wallet-funder.key, ETH on Base) sends the wallet 0.0003 ETH; it is not sent back.
//   APP=https://instantwallet.io CHROME=<chromium> node tools/cow-e2e.mjs /tmp/shots     (run from web/)
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
const APP = process.env.APP || "http://localhost:3111", OUT = process.argv[2];
const env = Object.fromEntries(fs.readFileSync(".env.local", "utf8").split("\n").filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]));
const RPC = `https://base-mainnet.g.alchemy.com/v2/${env.ALCHEMY_API_KEY}`;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const cast = a => execSync(`cast ${a} --rpc-url ${RPC}`, { encoding: "utf8" }).trim();
const usdc = a => BigInt(cast(`call ${USDC} "balanceOf(address)(uint256)" ${a}`).split(" ")[0]);
const eth = a => BigInt(cast(`balance ${a}`));
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
const page = await ctx.newPage();
page.on("pageerror", e => console.log("pageerror", e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await page.goto(`${APP}/`);
await page.getByText("Create wallet").tap();
await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 60000 });
const acct = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
console.log("wallet", acct.address);
const key = fs.readFileSync(os.homedir() + "/.instant-wallet-funder.key", "utf8").trim();
execSync(`cast send ${acct.address} --value 0.0003ether --private-key ${key} --rpc-url ${RPC}`, { stdio: "ignore" });
console.log("funded 0.0003 ETH");
await page.waitForTimeout(20000);
async function swap(fromSym, toSym, shot, via) {
  await page.evaluate(v => (v ? localStorage.setItem("iws.swapVia", v) : localStorage.removeItem("iws.swapVia")), via);
  await page.locator(".balance .btn", { hasText: "Apps" }).tap();
  await page.locator(".apps .asset", { has: page.locator(".sym", { hasText: /^Swap$/ }) }).tap();
  const fromSel = page.locator(".swap .field").first().locator(".pill.select");
  await fromSel.waitFor({ timeout: 20000 });
  if (!((await fromSel.textContent()) || "").includes(fromSym)) {
    await fromSel.tap();
    await page.getByPlaceholder(/Type to filter|Search any coin/).fill(fromSym.toLowerCase());
    await page.locator(".swap .picker .pill", { has: page.locator("b", { hasText: new RegExp(`^${fromSym}$`) }) }).first().tap();
  }
  await page.getByText("Max", { exact: true }).tap();
  await page.waitForTimeout(2500);
  const toSel = page.locator(".swap .pair .pill.select").nth(1);
  await toSel.tap({ timeout: 8000 });
  await page.getByPlaceholder(/Type to filter|Search any coin/).fill(toSym.toLowerCase());
  await page.locator(".swap .picker .pill", { has: page.locator("b", { hasText: new RegExp(`^${toSym}$`) }) }).first().tap();
  try {
    await page.waitForTimeout(1500);
    await page.locator(".swap .confirm:not(.pending)").waitFor({ timeout: 40000 });
    await page.waitForFunction(() => !document.querySelector(".go-swap")?.disabled, null, { timeout: 40000 });
  } catch (e) {
    await page.screenshot({ path: `${OUT}/${shot}-stuck.png` });
    console.log("STUCK. on screen:", (await page.locator(".swap").innerText()).replace(/\n+/g, " | "));
    throw e;
  }
  console.log(shot, "form:", (await page.locator(".swap").innerText()).replace(/\n+/g, " | "));
  await page.screenshot({ path: `${OUT}/${shot}-swap.png` });
  await page.locator(".go-swap").tap();
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `${OUT}/${shot}-waiting.png` });
  await page.getByText("Executed", { exact: true }).waitFor({ timeout: 240000 }).catch(async e => {
    console.log("on screen:", (await page.locator(".swap").innerText()).replace(/\n+/g, " | "));
    await page.screenshot({ path: `${OUT}/${shot}-error.png` });
    throw e;
  });
  await page.screenshot({ path: `${OUT}/${shot}-done.png` });
  await page.getByText("Done").tap();
  await page.waitForTimeout(15000);
}
await swap("ETH", "USDC", "c1", null);
const e0 = eth(acct.address), u0 = usdc(acct.address);
console.log("after relay swap: ETH", e0, "USDC", u0);
await swap("USDC", "ETH", "c2", "cow");
const e1 = eth(acct.address), u1 = usdc(acct.address);
console.log("after CoW swap: ETH", e1, "USDC", u1);
// Max leaves a little USDC (room for a relay fee): what matters is that most of it went and ETH came back
console.log(u0 > 0n && u1 < u0 / 10n && e1 > e0 * 10n ? "PASS sold USDC for ETH through CoW from the Swap screen" : "FAIL");
await page.screenshot({ path: `${OUT}/c3-home.png` });
await browser.close();
