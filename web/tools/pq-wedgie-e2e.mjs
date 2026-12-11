// A post-quantum wedgie on a post-quantum Instant Wallet, end to end (docs/PQ.md), on an Ethereum fork: a new wallet,
// the upgrade, then Settings → Edit signers → Add a wedgie with a wedgie in PQ Safe Signer plugged in, set to need
// both (2 of 2). Then a send: Face ID signs, the wedgie signs on the transaction's page, it executes.
//
// The wedgie is a virtual one (tools/wedgie/pqvirtual.mjs): wedgie-dev's RP2040 in software running the real
// MicroPython build, its software secure chip, and PQ Safe Signer from wedgie.dev's shelf. The page talks to it
// over a serial port, as Chrome does to a real one. It presses its own green button.
//
//   cd web && NEXT_PUBLIC_PQ=1 npx next build && WEDGIE_DEV=<a checkout of wedgie-dev> node tools/pq-wedgie-e2e.mjs [shots dir]
//
// Starts its own anvil (Ethereum fork, port 8548) and app (http://localhost:3103) and stops them at the end. Needs
// ALCHEMY_API_KEY in web/.env.local. The first run makes the virtual wedgie's keys (minutes); they are kept in
// WEDGIE_KEEP (default: the temp folder) for the next.
import { chromium } from "playwright-core";
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { FAKE_SERIAL, virtualPQWedgie } from "./wedgie/pqvirtual.mjs";

const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pq-wedgie-e2e-"));
fs.mkdirSync(OUT, { recursive: true });
// APP=https://pq.instantwallet.io: the real site with real money, a few cents of ETH from FUNDER_KEY_FILE (no fork).
const LIVE = process.env.APP || "";
const APP = LIVE || "http://localhost:3103";
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const RELAY_KEY = generatePrivateKey(); // a fresh relay each run, funded on the fork, never saved
const relay = privateKeyToAccount(RELAY_KEY).address;
const DEV = process.env.WEDGIE_DEV;
if (!DEV) throw new Error("WEDGIE_DEV=<a checkout of wedgie-dev>");

const env = Object.fromEntries(
  fs.readFileSync(".env.local", "utf8").split("\n").map(l => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2]]),
);
if (!env.ALCHEMY_API_KEY) throw new Error("ALCHEMY_API_KEY missing in web/.env.local");
const RPC = LIVE ? `https://eth-mainnet.g.alchemy.com/v2/${env.ALCHEMY_API_KEY}` : "http://127.0.0.1:8548";
if (!LIVE && !fs.existsSync(".next/BUILD_ID")) throw new Error("No build: NEXT_PUBLIC_PQ=1 npx next build");
const FUNDER_KEY = LIVE ? fs.readFileSync((process.env.FUNDER_KEY_FILE || "~/.instant-wallet-funder.key").replace(/^~/, os.homedir()), "utf8").trim() : "";
const funder = LIVE ? execSync("cast wallet address --private-key $K", { encoding: "utf8", env: { ...process.env, K: FUNDER_KEY } }).trim() : "";
const COIN = LIVE ? "ETH" : "USDC";

let fails = 0;
const ok = (c, m) => {
  console.log(`${c ? "PASS" : "FAIL"} ${m}`);
  if (!c) fails++;
};
const cast = a => execSync(`cast ${a} --rpc-url ${RPC}`, { encoding: "utf8" }).trim();
const num = s => BigInt(s.split(" ")[0]);
const usdcOf = a => (LIVE ? 0n : num(cast(`call ${USDC} "balanceOf(address)(uint256)" ${a}`)));
const nonce = a => Number(num(cast(`call ${a} "nonce()(uint256)"`)));
const rand = () => "0x" + [...crypto.getRandomValues(new Uint8Array(20))].map(b => b.toString(16).padStart(2, "0")).join("");
const up = async (url, s = 90) => {
  for (let i = 0; i < s; i++) {
    if (await fetch(url, { method: url === RPC ? "POST" : "GET", headers: { "content-type": "application/json" }, body: url === RPC ? '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' : undefined }).then(r => r.ok, () => false)) return;
    await new Promise(r => setTimeout(r, 1000));
  }
  throw new Error(`${url} never came up`);
};

const kids = [];
const run = (cmd, args, extra = {}) => {
  const k = spawn(cmd, args, { env: { ...process.env, ...extra }, stdio: ["ignore", "ignore", "pipe"] });
  k.stderr.on("data", d => process.env.VERBOSE && process.stderr.write(d));
  kids.push(k);
  return k;
};
process.on("exit", () => kids.forEach(k => k.kill()));
process.on("SIGINT", () => process.exit(1));

// the wedgie first: making its keys is the long part, and nothing else waits on a clock meanwhile
const wedgie = await virtualPQWedgie({ dev: DEV, keep: process.env.WEDGIE_KEEP || path.join(os.tmpdir(), "pq-virtual-wedgie.json"), log: console.log });
const WOWNER = wedgie.hello.pq_owner;

if (!LIVE) {
run("anvil", ["--fork-url", `https://eth-mainnet.g.alchemy.com/v2/${env.ALCHEMY_API_KEY}`, "--port", "8548", "--silent"]);
await up(RPC);
cast(`rpc anvil_setBalance ${relay} 0x8ac7230489e80000`); // 10 ETH
run("npx", ["next", "start", "-p", "3103"], {
  NEXT_PUBLIC_PQ: "1",
  RPC_URL_1: RPC,
  RELAYER_PRIVATE_KEY: RELAY_KEY,
  KV_FILE: path.join(OUT, "store.json"),
  LOCAL_TOKENS_ONLY: "1",
  LOCAL_TOKENS: USDC,
});
await up(`${APP}/api/version`);
}

const browser = await chromium.launch({ channel: "chrome" });
// a computer's window: a wedgie plugs into a computer
const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
const page = await ctx.newPage();
page.on("pageerror", e => console.log("pageerror", e.message));
await page.exposeFunction("__vwRead", () => wedgie.take());
await page.exposeFunction("__vwWrite", bytes => wedgie.write(bytes));
await page.addInitScript(FAKE_SERIAL);
// The virtual chip runs several times slower than a real one, so the page's waits for the wedgie (a hello in 2.5 s)
// would give up on it. Every long wait in the page is stretched instead; nothing in the app is changed for the test.
await page.addInitScript(`(() => { const st = window.setTimeout; window.setTimeout = (f, ms, ...a) => st(f, ms >= 1500 ? ms * ${Number(process.env.SLOW || 10)} : ms, ...a); })();`);
const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
});
const owners = a => cast(`call ${a} "getOwners()(address[])"`).toLowerCase();
const threshold = a => Number(cast(`call ${a} "getThreshold()(uint256)"`));
const shot = n => page.screenshot({ path: `${OUT}/${n}.png` });
const orShot = n => async e => {
  console.log("on screen:", await page.locator(".err").allTextContents());
  await shot(`${n}-error`);
  throw e;
};
const home = async () => {
  await page.goto(`${APP}/`);
  await page.getByRole("button", { name: `Send ${COIN}` }).first().waitFor({ timeout: 60000 });
};

try {
  await page.goto(`${APP}/`);
  await page.getByText("Create wallet").click();
  await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 30000 });
  const acct = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  console.log("wallet", acct.address, "wedgie", WOWNER);
  if (LIVE) {
    const tx = JSON.parse(execSync(`cast send ${acct.address} --value ${process.env.FUND || "0.00036"}ether --private-key $K --rpc-url ${RPC} --json`, { encoding: "utf8", env: { ...process.env, K: FUNDER_KEY } }));
    ok(tx.status === "0x1", `funded with ETH on Ethereum (${tx.transactionHash})`);
  } else cast(`rpc anvil_setStorageAt ${USDC} ${execSync(`cast index address ${acct.address} 9`, { encoding: "utf8" }).trim()} 0x${(500_000_000n).toString(16).padStart(64, "0")}`);
  await page.reload();
  await page.getByRole("button", { name: `Send ${COIN}` }).first().waitFor({ timeout: 90000 });

  // ---- 1. the upgrade (the wallet's first transaction here: it sets the wallet up too)
  await page.getByRole("button", { name: "Settings" }).click();
  const upg = page.getByRole("button", { name: "Upgrade to post-quantum" });
  await upg.scrollIntoViewIfNeeded({ timeout: 30000 });
  await upg.click();
  const sign = page.getByRole("button", { name: "Sign", exact: true });
  await sign.waitFor({ timeout: 60000 }).catch(orShot("1"));
  console.log("  the upgrade's sheet:", (await page.locator(".sheet").last().innerText()).replace(/\s+/g, " ").slice(-160));
  await sign.click();
  await page.getByText("Post-quantum: On").waitFor({ timeout: 120000 }).catch(orShot("1"));
  const now = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  const tsx = code => execSync(`node_modules/.bin/tsx -e '${code}'`, { encoding: "utf8" }).trim();
  const both = tsx(`import("./lib/safe/pq/lean.ts").then(m => console.log(m.pqSignerAddress("${acct.qx}", "${acct.qy}", ${JSON.stringify(now.pq)})))`).toLowerCase();
  ok(owners(acct.address) === `[${both}]`, "the wallet is upgraded: its one signer needs the passkey and its leanSPHINCS key");
  await shot("1-upgraded");

  // ---- 2. Settings → Edit signers → Add a wedgie: the one plugged in runs PQ Safe Signer
  const fresh = cast(`code ${WOWNER}`) === "0x"; // on the real chain a second run finds it there
  ok(fresh || !!LIVE, "the wedgie's owner contract isn't on the chain yet");
  await home();
  await page.getByRole("button", { name: "Settings" }).click();
  const edit = page.getByRole("button", { name: "Edit signers" });
  await edit.scrollIntoViewIfNeeded({ timeout: 30000 });
  await edit.click();
  await page.getByRole("button", { name: "Add a wedgie" }).click();
  const find = page.getByRole("button", { name: "Find my wedgie" });
  const ready = page.getByText("Wedgie ready");
  await Promise.race([find.waitFor({ timeout: 30000 }), ready.waitFor({ timeout: 30000 })]).catch(orShot("2"));
  if (await find.isVisible().catch(() => false)) await find.click();
  await ready.waitFor({ timeout: 240000 }).catch(orShot("2"));
  await shot("2-ready");
  const sheet = page.locator(".sheet").last();
  ok(((await sheet.textContent()) || "").includes("Post-quantum"), "the sheet says the wedgie is a post-quantum one, ready to add");
  // both must sign from now on: 2 of 2
  await sheet.getByRole("button", { name: "More" }).click();
  ok(((await sheet.textContent()) || "").includes("2 of 2"), "set to need 2 of 2");
  const head0 = Number(cast("block-number"));
  const r0 = usdcOf(relay);
  await sheet.getByRole("button", { name: "Add it as a signer" }).click();
  await sign.waitFor({ timeout: 60000 }).catch(orShot("2"));
  await shot("2-confirm");
  console.log("  the add's sheet:", (await sheet.innerText()).replace(/\s+/g, " ").slice(-160));
  ok(((await sheet.textContent()) || "").toLowerCase().includes(WOWNER.slice(-4).toLowerCase()), "the confirm shows the address on the wedgie's screen");
  await sign.click();
  for (let i = 0; i < 120 && !owners(acct.address).includes(WOWNER.toLowerCase()); i++) await page.waitForTimeout(1000);
  await shot("2-added");
  ok(owners(acct.address) === `[${WOWNER.toLowerCase()}, ${both}]`, "on chain the wedgie's owner contract is a signer, beside the passkey's");
  ok(threshold(acct.address) === 2, "and the wallet needs 2 of 2");
  ok(cast(`code ${WOWNER}`) !== "0x" && cast(`call ${WOWNER} "slh()(address)"`).length === 42, "the relay put the wedgie's contracts out in the same transaction");
  const adds = JSON.parse(cast(`logs --from-block ${head0} --address ${acct.address} --json`));
  const rcA = JSON.parse(cast(`receipt ${adds.at(-1).transactionHash} --json`));
  ok(LIVE || usdcOf(relay) > r0, `adding it (${adds.at(-1).transactionHash}): ${Number(rcA.gasUsed)} gas, fee ${Number(usdcOf(relay) - r0) / 1e6} USDC`);
  await page.waitForTimeout(6000);
  await home();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByText("Post-quantum: On").waitFor({ timeout: 60000 }).catch(orShot("2b"));
  ok((await page.locator(".card.step .led.warn").count()) === 0, "Post-quantum is still On, green: every signer is post-quantum");
  await shot("2-settings");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  ok(!!saved.pqWedgie?.pq?.root, "the wallet remembers the wedgie's keys");

  // ---- 3. a send: Face ID signs, then the wedgie on the transaction's page, then it executes
  await home();
  const BOB = LIVE ? funder : rand();
  const n0 = nonce(acct.address);
  const r1 = usdcOf(relay);
  await page.getByRole("button", { name: `Send ${COIN}` }).first().click();
  await page.getByPlaceholder("0x… or name.eth").fill(BOB);
  await page.locator("input.amount").fill(LIVE ? "0.02" : "10");
  await page.getByText("Review").click();
  await page.locator(".confirm .btn-green:not([disabled])").waitFor({ timeout: 30000 }).catch(orShot("3"));
  await page.waitForTimeout(2000);
  await shot("3-review");
  console.log("  the send's sheet:", (await page.locator(".confirm").innerText()).replace(/\s+/g, " ").slice(-160));
  await page.locator(".confirm .btn-green").click();
  // its page: two signer rows, Face ID's signed, the wedgie's with a Sign button
  const wsign = page.locator(".keyrow .btn-green", { hasText: "Sign" }).first();
  await wsign.waitFor({ timeout: 60000 }).catch(orShot("3"));
  await shot("3-page");
  ok((await page.getByText("✓ Signed").count()) === 1, "the transaction's page: Face ID has signed, 1 of 2");
  const p0 = wedgie.presses;
  const t0 = Date.now();
  await wsign.click();
  await page.waitForTimeout(8000);
  await shot("3-wedgie");
  await page.waitForFunction(() => document.querySelectorAll(".keyrow").length > 0 && [...document.querySelectorAll(".keyrow")].filter(r => /✓ Signed/.test(r.textContent || "")).length >= 2, null, { timeout: 900000 }).catch(orShot("3"));
  ok(wedgie.presses > p0, `the wedgie signed with both its keys after ${wedgie.presses - p0} press(es) of green (${((Date.now() - t0) / 1000).toFixed(0)} s here, a virtual chip)`);
  ok(!/MemoryError|memory allocation failed|wedgie broke/.test(wedgie.text), "no memory error on the wedgie");
  await shot("3-signed");
  const exec = page.getByRole("button", { name: "Execute", exact: true });
  await exec.waitFor({ timeout: 30000 }).catch(orShot("3"));
  await exec.click();
  for (let i = 0; i < 180 && nonce(acct.address) === n0; i++) await page.waitForTimeout(1000);
  await shot("3-executed");
  ok(nonce(acct.address) === n0 + 1 && (LIVE || usdcOf(BOB) === 10_000_000n), "the send arrived: signed by the passkey's two keys and the wedgie's two keys");
  const head = Number(cast("block-number"));
  const logs = JSON.parse(cast(`logs --from-block ${head - 30} --address ${acct.address} 0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e --json`));
  const rc = JSON.parse(cast(`receipt ${logs.at(-1).transactionHash} --json`));
  const tx = JSON.parse(cast(`tx ${logs.at(-1).transactionHash} --json`));
  ok((tx.input.length - 2) / 2 > 2 * 5646, `it carried two leanSPHINCS signatures (${logs.at(-1).transactionHash}): ${Number(rc.gasUsed)} gas, ${(tx.input.length - 2) / 2} bytes, fee ${Number(usdcOf(relay) - r1) / 1e6} USDC`);
} catch (e) {
  console.log("stopped:", e?.message || e);
  console.log("virtual wedgie speed:", wedgie.speed.toFixed(2), "of a real one; it said last:", JSON.stringify(wedgie.text.slice(-300)));
  if (wedgie.errors.length) console.log("virtual wedgie:", wedgie.errors.join("\n"));
  fails++;
} finally {
  wedgie.stop();
  await browser.close();
}
console.log(fails ? `${fails} failed. Shots: ${OUT}` : `all passed. Shots: ${OUT}`);
process.exit(fails ? 1 : 0);
