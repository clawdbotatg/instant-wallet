// The post-quantum upgrade end to end (docs/PQ.md), on an Ethereum fork: a new wallet like any on instantwallet.io (its
// passkey is its one signer), a send, then Settings → Post-quantum → Upgrade: the same wallet, its owner swapped for
// the one that needs the passkey AND a leanSPHINCS key. Then a send with both, and signed out and back in.
//
//   cd web && NEXT_PUBLIC_PQ=1 npx next build && node tools/pq-upgrade-e2e.mjs [shots dir]
//
// Starts its own anvil (Ethereum fork, port 8547) and app (http://localhost:3102: a passkey works there without a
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
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // Ethereum: the upgrade is offered there only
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

run("anvil", ["--fork-url", `https://eth-mainnet.g.alchemy.com/v2/${env.ALCHEMY_API_KEY}`, "--port", "8547", "--silent"]);
await up(RPC);
cast(`rpc anvil_setBalance ${relay} 0x8ac7230489e80000`); // 10 ETH
run("npx", ["next", "start", "-p", "3102"], {
  NEXT_PUBLIC_PQ: "1",
  RPC_URL_1: RPC,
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
  const tsx = code => execSync(`node_modules/.bin/tsx -e '${code}'`, { encoding: "utf8" }).trim();
  const plain = tsx(`import("./lib/safe/core.ts").then(c => { const s = c.signerAddress("${acct.qx}", "${acct.qy}"); console.log(s + " " + c.safeAddress(s)); })`).split(" ");
  ok(!acct.pq && acct.burnerSigner === plain[0] && acct.address === plain[1], "a new wallet is a plain one: its passkey's signer, the address that signer makes, no post-quantum key");
  console.log("wallet", acct.address, "signer", acct.burnerSigner);

  cast(`rpc anvil_setStorageAt ${USDC} ${execSync(`cast index address ${acct.address} 9`, { encoding: "utf8" }).trim()} 0x${(500_000_000n).toString(16).padStart(64, "0")}`);
  await page.reload();
  await page.getByRole("button", { name: "Send USDC" }).first().waitFor({ timeout: 30000 });

  const send = async (to, amount, shot) => {
    await page.getByRole("button", { name: "Send USDC" }).first().tap();
    await page.getByPlaceholder("0x… or name.eth").fill(to);
    await page.locator("input.amount").fill(amount);
    await page.getByText("Review").tap();
    await page.locator(".confirm .btn-green:not([disabled])").waitFor({ timeout: 30000 }).catch(async e => {
      console.log("on screen:", await page.locator(".err").allTextContents());
      await page.screenshot({ path: `${OUT}/${shot}-review-error.png` });
      throw e;
    });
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

  // ---- 1. a first send, as on instantwallet.io: the passkey alone. FRESH=1 skips it: the upgrade is then the
  // wallet's first transaction on the network, and sets it up there too.
  if (!process.env.FRESH) {
    const BOB = rand();
    const s1 = await send(BOB, "25", "1");
    ok(usdcOf(BOB) === 25_000_000n, `the first send arrived (${s1.toFixed(1)} s from the tap)`);
    ok(owners(acct.address) === `[${plain[0].toLowerCase()}]`, "on chain the wallet's one signer is its passkey's");
    const rc1 = await receiptOf(BOB);
    ok(rc1.bytes < 5000, `a plain first send: ${rc1.gas} gas, ${rc1.bytes} bytes`);
  } else ok(cast(`code ${acct.address}`) === "0x", "the wallet has never sent here: not on the chain yet");

  // TWO=1: the wallet gets a second signer first (a plain address; the fork lets the wallet add it, no signature).
  // The upgrade still goes through, the passkey's signer is swapped where it sits in the list, and the status is
  // "Partly" with a yellow light: the other signer still signs alone.
  const TWO = !!process.env.TWO;
  const OTHER = rand();
  if (TWO) {
    cast(`rpc anvil_setBalance ${acct.address} 0xde0b6b3a7640000`);
    cast(`rpc anvil_impersonateAccount ${acct.address}`);
    cast(`send ${acct.address} "addOwnerWithThreshold(address,uint256)" ${OTHER} 1 --from ${acct.address} --unlocked`);
    cast(`rpc anvil_stopImpersonatingAccount ${acct.address}`);
    ok(owners(acct.address) === `[${OTHER.toLowerCase()}, ${plain[0].toLowerCase()}]`, "the wallet has two signers: another address, then the passkey's");
    await page.goto(`${APP}/`);
    await page.getByRole("button", { name: "Send USDC" }).first().waitFor({ timeout: 30000 });
    await page.waitForTimeout(4000);
  }

  // ---- 2. Settings → Post-quantum on Ethereum → Upgrade (Face ID: the key) → Sign (Face ID: the wallet)
  await page.getByRole("button", { name: "Settings" }).tap();
  const up = page.getByRole("button", { name: "Upgrade to post-quantum" });
  await up.scrollIntoViewIfNeeded({ timeout: 30000 });
  await page.screenshot({ path: `${OUT}/2-settings.png` });
  const r0 = usdcOf(relay);
  const head0 = Number(cast("block-number"));
  await up.tap();
  const sign = page.getByRole("button", { name: "Sign", exact: true });
  await sign.waitFor({ timeout: 60000 }).catch(async e => {
    console.log("on screen:", await page.locator(".err").allTextContents());
    await page.screenshot({ path: `${OUT}/2-error.png` });
    throw e;
  });
  await page.screenshot({ path: `${OUT}/2-ready.png` });
  await sign.tap();
  await page.getByText(TWO ? "Post-quantum: Partly" : "Post-quantum: On").waitFor({ timeout: 120000 }).catch(async e => {
    console.log("on screen:", await page.locator(".err").allTextContents());
    await page.screenshot({ path: `${OUT}/2-error.png` });
    throw e;
  });
  await page.screenshot({ path: `${OUT}/2-on.png` });
  const now = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  ok(/^0x[0-9a-f]{36}$/.test(now.pq?.seed || "") && /^0x[0-9a-f]{36}$/.test(now.pq?.root || "") && now.pqOn?.join() === "1", `the account now has a leanSPHINCS key, on Ethereum (${now.pq?.seed})`);
  const both = tsx(`import("./lib/safe/pq/lean.ts").then(m => console.log(m.pqSignerAddress("${acct.qx}", "${acct.qy}", ${JSON.stringify(now.pq)})))`);
  ok(now.address === acct.address, "the same wallet, the same address");
  if (TWO) {
    ok(owners(acct.address) === `[${OTHER.toLowerCase()}, ${both.toLowerCase()}]`, "on chain the passkey's signer is now the one that needs both keys; the other signer stays");
    ok((await page.locator(".card.step .led.warn").count()) === 1, "the light is yellow");
  } else ok(owners(acct.address) === `[${both.toLowerCase()}]`, "on chain its one signer is now the one that needs both keys");
  ok(cast(`call ${both} "curve()(address)"`).toLowerCase() === plain[0].toLowerCase() && cast(`call ${both} "slh()(address)"`).length === 42, "that signer names the passkey's signer and the leanSPHINCS key's LeanKey");
  const ups = JSON.parse(cast(`logs --from-block ${head0} --address ${acct.address} --json`));
  const rcU = JSON.parse(cast(`receipt ${ups.at(-1).transactionHash} --json`));
  const txU = JSON.parse(cast(`tx ${ups.at(-1).transactionHash} --json`));
  ok(usdcOf(relay) > r0, `the upgrade: ${Number(rcU.gasUsed)} gas, ${(txU.input.length - 2) / 2} bytes, fee ${Number(usdcOf(relay) - r0) / 1e6} USDC`);
  await page.goto(`${APP}/`);
  await page.getByRole("button", { name: "Send USDC" }).first().waitFor({ timeout: 30000 });

  // ---- 3. a send from the upgraded wallet: both signatures
  const CAROL = rand();
  const r1 = usdcOf(relay);
  const s2 = await send(CAROL, "10", "3");
  ok(usdcOf(CAROL) === 10_000_000n, `a send after the upgrade arrived (${s2.toFixed(1)} s from the tap)`);
  const rc2 = await receiptOf(CAROL);
  ok(rc2.bytes > 5646, `it carried the leanSPHINCS signature: ${rc2.gas} gas, ${rc2.bytes} bytes, fee ${Number(usdcOf(relay) - r1) / 1e6} USDC`);

  if (TWO) throw Object.assign(new Error("two signers: done"), { done: true });

  // ---- 4. signed out, then back in with the same passkey: the same wallet, and the chain says it was upgraded
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${APP}/`);
  await page.getByText("Select existing passkey").tap();
  await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 60000 });
  await page.getByRole("button", { name: "Send USDC" }).first().waitFor({ timeout: 30000 });
  await page.waitForFunction(() => !!JSON.parse(localStorage.getItem("iws.account") || "{}").pq, null, { timeout: 30000 }).catch(() => {});
  const back = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  ok(back.address === acct.address && back.pq?.root === now.pq.root && back.pqOn?.join() === "1", "signing in again opens the same wallet, and finds its post-quantum key on chain with no Face ID");
  const DAVE = rand();
  await send(DAVE, "5", "4");
  ok(usdcOf(DAVE) === 5_000_000n, "and it sends");

  // ---- 5. a newer build of the verifier is out. The wallet is put back on the build before (the fork lets the
  // wallet itself swap its owner, no signature), as a wallet upgraded before the newest build came out is: the gear gets a red 1,
  // Post-quantum is the first card in Settings, and Update moves it to the newest build with the same two Face IDs.
  const here = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  const first = JSON.parse(
    tsx(`import("./lib/safe/pq/lean.ts").then(m => { const pq = m.onVer({ seed: "${here.pq.seed}", root: "${here.pq.root}" }, m.LATEST - 1); console.log(JSON.stringify({ latest: m.LATEST, newest: m.pqSignerAddress("${acct.qx}", "${acct.qy}", m.onVer(pq, m.LATEST)), old: m.pqSignerAddress("${acct.qx}", "${acct.qy}", pq), parts: m.pqDeployCalls("${acct.qx}", "${acct.qy}", pq).map(d => ({ address: d.address, to: d.call.to, data: d.call.data })) })); })`),
  );
  ok(first.newest.toLowerCase() === both.toLowerCase() && first.old.toLowerCase() !== both.toLowerCase(), "the upgrade above went to the newest build; the build before's signer is another address");
  cast(`rpc anvil_impersonateAccount ${relay}`);
  for (const d of first.parts) if (cast(`code ${d.address}`) === "0x") cast(`send ${d.to} ${d.data} --from ${relay} --unlocked`);
  cast(`rpc anvil_stopImpersonatingAccount ${relay}`);
  cast(`rpc anvil_setBalance ${acct.address} 0xde0b6b3a7640000`);
  cast(`rpc anvil_impersonateAccount ${acct.address}`);
  cast(`send ${acct.address} "swapOwner(address,address,address)" 0x0000000000000000000000000000000000000001 ${both} ${first.old} --from ${acct.address} --unlocked`);
  cast(`rpc anvil_stopImpersonatingAccount ${acct.address}`);
  ok(owners(acct.address) === `[${first.old.toLowerCase()}]`, "the wallet is on the build before the newest");
  await page.goto(`${APP}/`);
  await page.getByRole("button", { name: "Send USDC" }).first().waitFor({ timeout: 30000 });
  const badge = page.locator(".fab-settings .fab-badge");
  await badge.waitFor({ timeout: 30000 }).catch(() => {});
  ok((await badge.count()) === 1 && (await badge.textContent()) === "1", "the gear has a red 1");
  await page.screenshot({ path: `${OUT}/5-badge.png` });
  // it still sends where it is, before the update
  const ERIN = rand();
  await send(ERIN, "3", "5a");
  ok(usdcOf(ERIN) === 3_000_000n, "on the build before it still sends");
  await page.getByRole("button", { name: /^Settings/ }).tap();
  const upd = page.getByRole("button", { name: "Update post-quantum" });
  await upd.waitFor({ timeout: 30000 });
  ok(((await page.locator(".sheet .card").first().textContent()) || "").startsWith("Post-quantum on"), "Post-quantum is the first card in Settings");
  await page.screenshot({ path: `${OUT}/5-settings.png` });
  const headU = Number(cast("block-number"));
  const rU = usdcOf(relay);
  await upd.tap();
  await sign.waitFor({ timeout: 60000 }).catch(async e => {
    console.log("on screen:", await page.locator(".err").allTextContents());
    await page.screenshot({ path: `${OUT}/5-error.png` });
    throw e;
  });
  await page.screenshot({ path: `${OUT}/5-ready.png` });
  await sign.tap();
  await page.waitForFunction(() => [...document.querySelectorAll(".card.step")].some(c => /Post-quantum: On$/.test((c.textContent || "").trim())), null, { timeout: 120000 }).catch(async e => {
    console.log("on screen:", await page.locator(".err").allTextContents());
    await page.screenshot({ path: `${OUT}/5-error.png` });
    throw e;
  });
  await page.screenshot({ path: `${OUT}/5-updated.png` });
  ok(owners(acct.address) === `[${both.toLowerCase()}]`, "on chain its one signer is the newest build's again");
  const upl = JSON.parse(cast(`logs --from-block ${headU} --address ${acct.address} --json`));
  const rcP = JSON.parse(cast(`receipt ${upl.at(-1).transactionHash} --json`));
  ok(usdcOf(relay) > rU, `the update: ${Number(rcP.gasUsed)} gas, fee ${Number(usdcOf(relay) - rU) / 1e6} USDC`);
  await page.goto(`${APP}/`);
  await page.getByRole("button", { name: "Send USDC" }).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(4000);
  ok((await badge.count()) === 0, "the red 1 is gone");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  ok(saved.pq?.v === first.latest && first.latest === 2, "the saved key names the newest build (2)");
  const FRAN = rand();
  await send(FRAN, "2", "5b");
  ok(usdcOf(FRAN) === 2_000_000n, "and it sends");

  // ---- 6. the phone is lost. A new phone (another browser, another passkey) asks for the wallet, the DAO's 7-day
  // recovery puts its plain passkey signer in, and the both-keys owner is out. The new phone sends with its
  // passkey alone and is offered the upgrade again.
  const R7 = "0x088f6cfD8BB1dDb1BB069CCb3fc1A98927D233f2";
  const DAO = "0xeF899e80aA814ab8D8e232f9Ed6403A633C727ec";
  ok(cast(`call ${R7} "isGuardian(address,address)(bool)" ${acct.address} ${DAO}`) === "true", "after the upgrade the DAO is still the recovery address");
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page2 = await ctx2.newPage();
  page2.on("pageerror", e => console.log("pageerror2", e.message));
  const cdp2 = await ctx2.newCDPSession(page2);
  await cdp2.send("WebAuthn.enable");
  await cdp2.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
  });
  await page2.goto(`${APP}/`);
  await page2.getByRole("button", { name: "Recover a wallet" }).tap();
  await page2.getByPlaceholder("Your wallet: 0x… or name.eth").fill(acct.address);
  await page2.getByRole("button", { name: "Make a new signer" }).tap();
  await page2.getByText("Waiting for recovery").first().waitFor({ timeout: 30000 });
  await page2.screenshot({ path: `${OUT}/6-waiting.png` });
  const acct2 = await page2.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  ok(acct2.address === acct.address && acct2.burnerSigner !== plain[0] && !acct2.pq, "the new phone: the same wallet, a new plain passkey signer");
  cast(`rpc anvil_setBalance ${DAO} 0xde0b6b3a7640000`);
  cast(`rpc anvil_impersonateAccount ${DAO}`);
  cast(`send ${R7} "confirmRecovery(address,address[],uint256,bool)" ${acct.address} "[${acct2.burnerSigner}]" 1 true --from ${DAO} --unlocked`);
  // the old phone is told, while it can still cancel
  await page.goto(`${APP}/`);
  const alert = page.getByText("Someone is recovering this wallet");
  await alert.first().waitFor({ timeout: 40000 }).catch(() => {});
  await page.screenshot({ path: `${OUT}/6-alert.png` });
  ok((await alert.count()) > 0, "the upgraded phone is told someone is recovering the wallet");
  cast("rpc evm_increaseTime 604801");
  cast("rpc evm_mine");
  cast(`send ${R7} "finalizeRecovery(address)" ${acct.address} --from ${DAO} --unlocked`);
  cast(`rpc anvil_stopImpersonatingAccount ${DAO}`);
  ok(owners(acct.address) === `[${acct2.burnerSigner.toLowerCase()}]`, "recovery finished: the new phone's passkey signer is the one signer, the both-keys one is out");
  await page2.goto(`${APP}/`);
  await page2.getByRole("button", { name: "Send USDC" }).first().waitFor({ timeout: 40000 });
  await page2.waitForTimeout(6000);
  ok(!(await page2.getByText("Waiting for recovery").first().isVisible().catch(() => false)), "the new phone sees it is a signer");
  const GINA = rand();
  await page2.getByRole("button", { name: "Send USDC" }).first().tap();
  await page2.getByPlaceholder("0x… or name.eth").fill(GINA);
  await page2.locator("input.amount").fill("4");
  await page2.getByText("Review").tap();
  await page2.locator(".confirm .btn-green:not([disabled])").waitFor({ timeout: 30000 });
  await page2.waitForTimeout(2000);
  await page2.locator(".confirm .btn-green").tap();
  await page2.getByRole("heading", { name: "Executed", exact: true }).waitFor({ timeout: 120000 }).catch(async e => {
    console.log("on screen:", await page2.locator(".err").allTextContents());
    await page2.screenshot({ path: `${OUT}/6-error.png` });
    throw e;
  });
  ok(usdcOf(GINA) === 4_000_000n, "the recovered wallet sends from the new phone, with its passkey alone");
  const rcG = await receiptOf(GINA);
  ok(rcG.bytes < 5646, `no leanSPHINCS signature on it: ${rcG.bytes} bytes`);
  await page2.getByText("Done").tap();
  await page2.getByRole("button", { name: /^Settings/ }).tap();
  await page2.getByRole("button", { name: "Upgrade to post-quantum" }).waitFor({ timeout: 30000 }).catch(() => {});
  await page2.screenshot({ path: `${OUT}/6-settings.png` });
  ok((await page2.getByRole("button", { name: "Upgrade to post-quantum" }).count()) === 1, "the new phone is offered the upgrade again");
  // the old phone: no longer a signer, and it doesn't claim to be post-quantum
  await page.goto(`${APP}/`);
  await page.waitForTimeout(15000);
  await page.screenshot({ path: `${OUT}/6-old-phone.png` });
} catch (e) {
  if (!e.done) fails++;
  console.log(e.done ? "" : "FAIL", e.message.split("\n")[0]);
  await page.screenshot({ path: `${OUT}/error.png` }).catch(() => {});
} finally {
  await browser.close();
}
console.log(fails ? `${fails} failed (shots: ${OUT})` : `all passed (shots: ${OUT})`);
process.exit(fails ? 1 : 0);
