// The staging site with real money, a few cents (docs/PQ.md): a new wallet in headless Chrome (a virtual passkey
// with PRF), funded with a little ETH on Base, a send, the post-quantum upgrade in Settings, and a send after it,
// all through the site's own relay.
//
//   cd web && APP=https://pq.instantwallet.io FUNDER_KEY_FILE=~/.instant-wallet-funder.key node tools/pq-live.mjs [shots dir]
//
// Costs about $0.30: the three fees, and what is left in the wallet (its passkey is gone when the browser closes).
// Needs ALCHEMY_API_KEY in web/.env.local (the script's own reads; never a public RPC).
// NOTE 12-09: the upgrade is Ethereum only now and this test still does it on Base, so its upgrade step fails.
// Use tools/pq-upgrade-e2e.mjs (an Ethereum fork) until this is moved to Ethereum.
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pq-live-"));
const APP = process.env.APP || "https://pq.instantwallet.io";
const KEYFILE = (process.env.FUNDER_KEY_FILE || "~/.instant-wallet-funder.key").replace(/^~/, os.homedir());
const env = Object.fromEntries(
  fs.readFileSync(".env.local", "utf8").split("\n").map(l => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2]]),
);
const RPC = `https://base-mainnet.g.alchemy.com/v2/${env.ALCHEMY_API_KEY}`;
const sh = (c, extra = {}) => execSync(c, { encoding: "utf8", env: { ...process.env, ...extra } }).trim();
const cast = a => sh(`cast ${a} --rpc-url ${RPC}`);
const FUNDER_KEY = fs.readFileSync(KEYFILE, "utf8").trim();
const funder = sh("cast wallet address --private-key $K", { K: FUNDER_KEY });
const ethOf = a => BigInt(cast(`balance ${a}`));

let fails = 0;
const ok = (c, m) => {
  console.log(`${c ? "PASS" : "FAIL"} ${m}`);
  if (!c) fails++;
};

const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const page = await ctx.newPage();
page.on("pageerror", e => console.log("pageerror", e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
});
try {
  await page.goto(`${APP}/`);
  ok(await page.getByText("Staging. Post-quantum upgrade, not audited.").isVisible(), "the site says it is the staging site");
  await page.getByText("Create wallet").tap();
  await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 30000 });
  const acct = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  ok(!acct.pq, `a new wallet, plain like any on instantwallet.io: ${acct.address}`);

  const tx = JSON.parse(sh(`cast send ${acct.address} --value 0.0003ether --private-key $K --rpc-url ${RPC} --json`, { K: FUNDER_KEY }));
  ok(tx.status === "0x1", `funded with 0.0003 ETH on Base (${tx.transactionHash})`);
  await page.reload();
  const row = page.getByRole("button", { name: "Send ETH" }).first();
  await row.waitFor({ timeout: 60000 });

  const send = async (dollars, shot) => {
    const f0 = ethOf(funder);
    await row.tap();
    await page.getByPlaceholder("0x… or name.eth").fill(funder);
    await page.locator("input.amount").fill(dollars);
    await page.getByText("Review").tap();
    await page.locator(".confirm .btn-green:not([disabled])").waitFor({ timeout: 30000 });
    await page.waitForTimeout(2500); // the quote
    console.log("  the sheet:", (await page.locator(".confirm").innerText()).replace(/\s+/g, " ").slice(0, 200));
    await page.screenshot({ path: `${OUT}/${shot}-review.png` });
    const t0 = Date.now();
    await page.locator(".confirm .btn-green").tap();
    await page.getByRole("heading", { name: "Executed", exact: true }).waitFor({ timeout: 120000 }).catch(async e => {
      console.log("on screen:", await page.locator(".err").allTextContents());
      await page.screenshot({ path: `${OUT}/${shot}-error.png` });
      throw e;
    });
    const s = (Date.now() - t0) / 1000;
    await page.screenshot({ path: `${OUT}/${shot}-sent.png` });
    await page.getByText("Done").tap();
    await page.waitForTimeout(4000);
    return { s, got: ethOf(funder) - f0 };
  };
  const last = () => {
    // the wallet's newest transaction: the Safe says ExecutionSuccess
    const head = Number(cast("block-number"));
    const logs = JSON.parse(cast(`logs --from-block ${head - 300} --address ${acct.address} 0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e --json`));
    const h = logs.at(-1).transactionHash;
    const rc = JSON.parse(cast(`receipt ${h} --json`));
    const t = JSON.parse(cast(`tx ${h} --json`));
    const wei = BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice) + BigInt(rc.l1Fee ?? 0);
    return `${h}: ${Number(rc.gasUsed)} gas, ${(t.input.length - 2) / 2} bytes, cost the relay ${Number(wei) / 1e18} ETH`;
  };

  const a = await send("0.02", "1");
  ok(a.got > 0n, `the first send arrived: ${Number(a.got) / 1e18} ETH, ${a.s.toFixed(1)} s from the tap`);
  console.log("  " + last());
  const owners = cast(`call ${acct.address} "getOwners()(address[])"`).toLowerCase();
  ok(owners === `[${acct.burnerSigner.toLowerCase()}]`, "on Base the wallet's one signer is its passkey's");

  // Settings → Post-quantum on Base → Upgrade (the key) → Sign (the wallet)
  await page.getByRole("button", { name: "Settings" }).tap();
  const up = page.getByRole("button", { name: "Upgrade to post-quantum" });
  await up.scrollIntoViewIfNeeded({ timeout: 30000 });
  const t0 = Date.now();
  await up.tap();
  const sign = page.getByRole("button", { name: "Sign", exact: true });
  const shown = async e => {
    console.log("on screen:", await page.locator(".err").allTextContents());
    await page.screenshot({ path: `${OUT}/up-error.png` });
    throw e;
  };
  await sign.waitFor({ timeout: 60000 }).catch(shown);
  await page.screenshot({ path: `${OUT}/up-ready.png` });
  await sign.tap();
  await page.getByText("Post-quantum: On").waitFor({ timeout: 120000 }).catch(shown);
  await page.screenshot({ path: `${OUT}/up-on.png` });
  const now = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  const after = cast(`call ${acct.address} "getOwners()(address[])"`).toLowerCase();
  ok(now.address === acct.address && after !== owners && cast(`call ${after.slice(1, -1)} "curve()(address)"`).toLowerCase() === acct.burnerSigner.toLowerCase(), `upgraded in ${((Date.now() - t0) / 1000).toFixed(1)} s: the same wallet, its signer now the one that needs both keys`);
  console.log("  " + last());
  await page.goto(`${APP}/`);
  await row.waitFor({ timeout: 60000 });

  const b = await send("0.04", "2");
  ok(b.got > 0n, `a send after the upgrade arrived: ${Number(b.got) / 1e18} ETH, ${b.s.toFixed(1)} s from the tap`);
  console.log("  " + last());
  console.log(`  left in the wallet: ${Number(ethOf(acct.address)) / 1e18} ETH`);
} catch (e) {
  fails++;
  console.log("FAIL", e.message.split("\n")[0]);
  await page.screenshot({ path: `${OUT}/error.png` }).catch(() => {});
} finally {
  await browser.close();
}
console.log(fails ? `${fails} failed (shots: ${OUT})` : `all passed (shots: ${OUT})`);
process.exit(fails ? 1 : 0);
