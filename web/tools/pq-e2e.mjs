// The post-quantum wallet end to end (docs/PQ.md), on a Base fork: a new wallet whose signer needs the passkey AND a
// leanSPHINCS key, two sends through the relay, then signed out and back in with the same passkey.
//
//   cd web && NEXT_PUBLIC_PQ=1 npx next build && node tools/pq-e2e.mjs [shots dir]
//
// Starts its own anvil (Base fork, port 8547) and app (http://localhost:3102: a passkey works there without a
// certificate) and stops them at the end. Needs ALCHEMY_API_KEY in web/.env.local. The passkey is virtual, with PRF.
import { chromium } from "playwright-core";
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pq-e2e-"));
const APP = "http://localhost:3102";
const RPC = "http://127.0.0.1:8547";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const RELAY_KEY = generatePrivateKey(); // a fresh relay each run, funded on the fork, never saved
const relay = privateKeyToAccount(RELAY_KEY).address;

const env = Object.fromEntries(
  fs.readFileSync(".env.local", "utf8").split("\n").map(l => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2]]),
);
if (!env.ALCHEMY_API_KEY) throw new Error("ALCHEMY_API_KEY missing in web/.env.local");
if (!fs.existsSync(".next/BUILD_ID")) throw new Error("No build: NEXT_PUBLIC_PQ=1 npx next build");

let fails = 0;
const ok = (c, m) => {
  console.log(`${c ? "PASS" : "FAIL"} ${m}`);
  if (!c) fails++;
};
const cast = a => execSync(`cast ${a} --rpc-url ${RPC}`, { encoding: "utf8" }).trim();
const num = s => BigInt(s.split(" ")[0]);
const usdcOf = a => num(cast(`call ${USDC} "balanceOf(address)(uint256)" ${a}`));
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

run("anvil", ["--fork-url", `https://base-mainnet.g.alchemy.com/v2/${env.ALCHEMY_API_KEY}`, "--network", "optimism", "--port", "8547", "--silent"]); // optimism: Base's P-256 precompile
await up(RPC);
cast(`rpc anvil_setBalance ${relay} 0x8ac7230489e80000`); // 10 ETH
run("npx", ["next", "start", "-p", "3102"], {
  NEXT_PUBLIC_PQ: "1",
  RPC_URL_8453: RPC,
  RELAYER_PRIVATE_KEY: RELAY_KEY,
  KV_FILE: path.join(OUT, "store.json"),
  LOCAL_TOKENS_ONLY: "1",
  LOCAL_TOKENS: USDC,
});
await up(`${APP}/api/version`);

const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const page = await ctx.newPage();
page.on("pageerror", e => console.log("pageerror", e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
});
const owners = a => cast(`call ${a} "getOwners()(address[])"`).toLowerCase();

try {
  await page.goto(`${APP}/`);
  await page.getByText("Create wallet").tap();
  await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 30000 });
  const acct = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  ok(/^0x[0-9a-f]{36}$/.test(acct.pq?.seed || "") && /^0x[0-9a-f]{36}$/.test(acct.pq?.root || ""), `the wallet has a leanSPHINCS key (${acct.pq?.seed})`);
  // the app's own maths, asked a second time through the forge helper's module
  const want = execSync(`node_modules/.bin/tsx -e 'import("./lib/safe/pq/lean.ts").then(async m => { const c = await import("./lib/safe/core.ts"); const s = m.pqSignerAddress("${acct.qx}", "${acct.qy}", ${JSON.stringify(acct.pq)}); console.log(s + " " + c.safeAddress(s) + " " + c.signerAddress("${acct.qx}", "${acct.qy}")); })'`, { encoding: "utf8" }).trim().split(" ");
  ok(acct.burnerSigner === want[0] && acct.address === want[1], "its signer is the one that needs both keys, and the wallet is that signer's");
  ok(acct.address !== execSync(`node_modules/.bin/tsx -e 'import("./lib/safe/core.ts").then(c => console.log(c.safeAddress("${want[2]}")))'`, { encoding: "utf8" }).trim(), "not the address the passkey alone would make");
  console.log("wallet", acct.address, "signer", acct.burnerSigner);

  cast(`rpc anvil_setStorageAt ${USDC} ${execSync(`cast index address ${acct.address} 9`, { encoding: "utf8" }).trim()} 0x${(500_000_000n).toString(16).padStart(64, "0")}`);
  await page.reload();
  await page.locator(".asset", { has: page.locator(".sym", { hasText: /^USDC$/ }) }).first().waitFor({ timeout: 30000 });

  const send = async (to, amount, shot) => {
    await page.locator(".asset", { has: page.locator(".sym", { hasText: /^USDC$/ }) }).first().tap();
    await page.getByPlaceholder("0x… or name.eth").fill(to);
    await page.locator("input.amount").fill(amount);
    await page.getByText("Review").tap();
    await page.locator(".confirm .btn-green:not([disabled])").waitFor({ timeout: 30000 });
    await page.waitForTimeout(2000); // the quote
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
    await page.waitForTimeout(3000);
    return s;
  };
  const receiptOf = async to => {
    const head = Number(cast("block-number"));
    const logs = JSON.parse(cast(`logs --from-block ${head - 5} --address ${USDC} "Transfer(address,address,uint256)" ${acct.address} ${to} --json`));
    const rc = JSON.parse(cast(`receipt ${logs.at(-1).transactionHash} --json`));
    const tx = JSON.parse(cast(`tx ${logs.at(-1).transactionHash} --json`));
    return { gas: Number(rc.gasUsed), bytes: (tx.input.length - 2) / 2 };
  };

  // ---- 1. the first send: the relay deploys the three signer contracts and the wallet, then sends
  const BOB = rand();
  const r0 = usdcOf(relay);
  const s1 = await send(BOB, "25", "1");
  ok(usdcOf(BOB) === 25_000_000n, `the first send arrived (${s1.toFixed(1)} s from the tap)`);
  ok(owners(acct.address) === `[${acct.burnerSigner.toLowerCase()}]`, "on chain the wallet's one signer is the one that needs both");
  ok(cast(`call ${acct.burnerSigner} "slh()(address)"`).length === 42 && cast(`call ${acct.burnerSigner} "curve()(address)"`).toLowerCase() === want[2].toLowerCase(), "that signer names the passkey's signer and the leanSPHINCS key's LeanKey");
  const f1 = usdcOf(relay) - r0;
  const rc1 = await receiptOf(BOB);
  ok(f1 > 0n, `the relay was paid: ${Number(f1) / 1e6} USDC for ${rc1.gas} gas, ${rc1.bytes} bytes`);

  // ---- 2. a second send: just the two signatures
  const CAROL = rand();
  const r1 = usdcOf(relay);
  const s2 = await send(CAROL, "10", "2");
  ok(usdcOf(CAROL) === 10_000_000n, `the second send arrived (${s2.toFixed(1)} s from the tap)`);
  const rc2 = await receiptOf(CAROL);
  ok(rc2.gas > 300_000 && rc2.bytes > 5646, `it carried the leanSPHINCS signature: ${rc2.gas} gas, ${rc2.bytes} bytes, fee ${Number(usdcOf(relay) - r1) / 1e6} USDC`);

  // ---- 3. signed out, then back in with the same passkey: the same wallet
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${APP}/`);
  await page.getByText("Select existing passkey").tap();
  await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 60000 });
  const back = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  ok(back.address === acct.address && back.pq?.root === acct.pq.root, "signing in again with the passkey opens the same wallet, with the same leanSPHINCS key");
  const DAVE = rand();
  await page.locator(".asset", { has: page.locator(".sym", { hasText: /^USDC$/ }) }).first().waitFor({ timeout: 30000 });
  await send(DAVE, "5", "3");
  ok(usdcOf(DAVE) === 5_000_000n, "and it sends");
} catch (e) {
  fails++;
  console.log("FAIL", e.message.split("\n")[0]);
  await page.screenshot({ path: `${OUT}/error.png` }).catch(() => {});
} finally {
  await browser.close();
}
console.log(fails ? `${fails} failed (shots: ${OUT})` : `all passed (shots: ${OUT})`);
process.exit(fails ? 1 : 0);
