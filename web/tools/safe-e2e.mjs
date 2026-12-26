// End to end for the Safe build (/safe) on a Base fork, through the real UI with a virtual passkey, a fake
// MetaMask (window.ethereum: only "send it myself" uses it now, no hot wallet since 10-14) and a fake wedgie (navigator.serial, signs with a test P-256 key
// exactly like the wedgie-safe app). Every send goes through /api/safe/relay, which pays gas and is paid in the batch.
//
//   anvil --fork-url <base rpc> --network optimism --port 8545 &
//   NEXT_PUBLIC_CHAINS=8453 BASE_RPC_URL=http://127.0.0.1:8545 LOCAL_TOKENS_ONLY=1 \
//     LOCAL_TOKENS=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 RELAYER_PRIVATE_KEY=<anvil key 0> npx next dev -p 3100 &
//   CHROME=<chromium> node tools/safe-e2e.mjs /tmp/shots
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { p256 } from "@noble/curves/nist.js";
import { hashTypedData } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const APP = process.env.APP || "http://localhost:3100";
const RPC = "http://127.0.0.1:8545";
const USDC = process.env.USDC || "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base; Ethereum: 0xA0b8…eB48
const RECOVERY = "0x088f6cfD8BB1dDb1BB069CCb3fc1A98927D233f2"; // 7 days, from the first setup
const R14 = "0x9BacD92F4687Db306D7ded5d4513a51EA05df25b"; // 14 days: your own recovery address, once the wedgie is paired
const R60 = "0x6aa9A8ad0582dB61A97A6E30eBa22Ba143D1E960"; // 60 days: the DAO, once the wedgie is paired
const on = (w, m) => cast(`call ${w} "isModuleEnabled(address)(bool)" ${m}`) === "true";
const guardians = (w, m) => cast(`call ${m} "getGuardians(address)(address[])" ${w}`).toLowerCase();
const DAO = "0xeF899e80aA814ab8D8e232f9Ed6403A633C727ec";
const OUT = process.argv[2] || "/tmp";
const cast = a => execSync(`cast ${a} --rpc-url ${RPC}`, { encoding: "utf8" }).trim();
const num = s => BigInt(s.split(" ")[0]);
const usdcOf = a => num(cast(`call ${USDC} "balanceOf(address)(uint256)" ${a}`));
let fails = 0;
const ok = (c, m) => {
  console.log(`${c ? "PASS" : "FAIL"} ${m}`);
  if (!c) fails++;
};
const rand = () => "0x" + [...crypto.getRandomValues(new Uint8Array(20))].map(b => b.toString(16).padStart(2, "0")).join("");
const sha = b => new Uint8Array(createHash("sha256").update(b).digest());
const hex = b => "0x" + Buffer.from(b).toString("hex");
const b64url = b => Buffer.from(b).toString("base64url");

// ---- the fake keys
const hot = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"); // anvil #1
let wedgiePk, wKey;
const newWedgie = () => {
  wedgiePk = p256.utils.randomSecretKey();
  const wPub = p256.getPublicKey(wedgiePk, false);
  wKey = { x: hex(wPub.slice(1, 33)), y: hex(wPub.slice(33)) };
};
newWedgie();
let wedgieSigns = 0;

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
ctx.setDefaultNavigationTimeout(120000); // a dev server under load compiles slowly
// every screenshot also reads the page: never a doubled warning sign, never a raw amount ("Amount: 300000000")
const ugly = new Set();
const watch = c =>
  c.on("page", p => {
    const shot = p.screenshot.bind(p);
    p.screenshot = async o => {
      const t = await p.evaluate(() => document.body.innerText).catch(() => "");
      for (const l of t.split("\n")) if (/⚠️\s*⚠️|^Amount: \d{7,}$/.test(l.trim())) ugly.add(`${o?.path?.split("/").pop()}: ${l.trim()}`);
      if (process.env.SAY) for (const l of t.split("\n")) if (/⚠️|^Amount:/.test(l)) console.log("  said", o?.path?.split("/").pop(), l.trim());
      return shot(o);
    };
  });
watch(ctx);
let page = await ctx.newPage();
page.on("pageerror", e => console.log("pageerror", e.message));
page.on("console", m => m.type() === "error" && console.log("console", m.text().slice(0, 300)));

const hotSign = async json => {
  const t = JSON.parse(json);
  delete t.types.EIP712Domain;
  return hot.signTypedData(t);
};
await page.exposeFunction("__hotSign", hotSign);
let wPieces = ""; // a big tx's data, sent ahead in pieces (safe_data), as wedgie-safe takes it
const fakeWedgie = async msg => {
  if (msg.type === "hello") return { id: msg.id, type: "hello", safe: wKey, safe_chunk: 4000 };
  if (msg.type === "safe_data") {
    if (msg.at === 0) wPieces = "";
    if (msg.at !== wPieces.length / 2 || msg.hex.length > 4000) return { id: msg.id, type: "error", error: "bad piece" };
    wPieces += msg.hex;
    return { id: msg.id, type: "safe_data", have: wPieces.length / 2 };
  }
  if (msg.type === "safe_sign") {
    wedgieSigns++;
    const t = msg.tx.data === "@" ? { ...msg.tx, data: "0x" + wPieces } : msg.tx;
    if (process.env.WEDGIE_DUMP) fs.appendFileSync(process.env.WEDGIE_DUMP, JSON.stringify(t) + "\n"); // what the wedgie is asked to show
    const h = hashTypedData({
      domain: { chainId: t.chainId, verifyingContract: t.safe },
      types: {
        SafeTx: [
          { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" },
          { name: "operation", type: "uint8" }, { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" },
          { name: "gasPrice", type: "uint256" }, { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" },
          { name: "nonce", type: "uint256" },
        ],
      },
      primaryType: "SafeTx",
      message: { ...t, value: BigInt(t.value), safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, nonce: BigInt(t.nonce) },
    });
    const authData = Buffer.concat([sha(Buffer.from("wedgie.dev")), Buffer.from([5, 0, 0, 0, 0])]);
    const fields = '"origin":"https://wedgie.dev"';
    const json = `{"type":"webauthn.get","challenge":"${b64url(Buffer.from(h.slice(2), "hex"))}",${fields}}`;
    const digest = sha(Buffer.concat([authData, Buffer.from(sha(Buffer.from(json)))]));
    const sig = p256.sign(digest, wedgiePk, { prehash: false, format: "compact" });
    const r = hex(sig.slice(0, 32)), s = hex(sig.slice(32));
    return { id: msg.id, type: "safe_sig", safeTxHash: h, ...wKey, r, s, authenticatorData: hex(authData), clientDataFields: fields };
  }
  return { id: msg.id, type: "error" };
};
await page.exposeFunction("__fakeWedgie", fakeWedgie);
const fakeKeys = hotAddr => {
  // fake MetaMask
  window.ethereum = {
    request: async ({ method, params }) => {
      if (method === "eth_requestAccounts" || method === "eth_accounts") return [hotAddr];
      if (method === "eth_signTypedData_v4") return window.__hotSign(params[1]);
      throw new Error("fake wallet: " + method);
    },
  };
  // fake wedgie on Web Serial
  const enc = new TextEncoder();
  const port = {
    getInfo: () => ({ usbVendorId: 0x2e8a }),
    async open() {
      let ctrl;
      this.readable = new ReadableStream({ start: c => (ctrl = c) });
      this.writable = new WritableStream({
        async write(chunk) {
          for (const line of new TextDecoder().decode(chunk).split("\n")) {
            if (!line.trim()) continue;
            const reply = await window.__fakeWedgie(JSON.parse(line));
            ctrl.enqueue(enc.encode(JSON.stringify(reply) + "\n"));
          }
        },
      });
    },
    async close() {},
  };
  Object.defineProperty(navigator, "serial", {
    configurable: true,
    value: { getPorts: async () => [port], requestPort: async () => port, addEventListener() {}, removeEventListener() {} },
  });
};
await ctx.addInitScript(fakeKeys, hot.address);

const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
});

// ---------------------------------------------------------------- level 1
await page.goto(`${APP}/`);
await page.getByText("Create wallet").tap();
await page.getByText("Apps", { exact: true }).waitFor({ timeout: 20000 });
const acct = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
console.log("wallet", acct.address, "burner signer", acct.burnerSigner);
ok(cast(`code ${acct.address}`) === "0x", "counterfactual: nothing deployed yet");
await page.screenshot({ path: `${OUT}/s1-home-empty.png` });

const slot = execSync(`cast index address ${acct.address} 9`, { encoding: "utf8" }).trim();
const setUsdc = (who, amt) => cast(`rpc anvil_setStorageAt ${USDC} ${execSync(`cast index address ${who} 9`, { encoding: "utf8" }).trim()} 0x${amt.toString(16).padStart(64, "0")}`);
setUsdc(acct.address, 2000_000_000n);
cast(`rpc anvil_setBalance ${acct.address} 0x2386f26fc10000`); // 0.01 ETH
void slot;
await page.locator('.asset[aria-label="Send USDC"]').first().waitFor({ timeout: 90000 }); // an empty wallet's coins are read every 30 s or more
await page.waitForTimeout(3000);
await page.screenshot({ path: `${OUT}/s2-home-funded.png` });

async function send(to, pickText, amount, shot, keys) {
  // the green send button on that asset's row (it skips the scanner and picks the asset)
  await page.locator(`.asset[aria-label="Send ${pickText}"]`).first().tap();
  await page.getByPlaceholder("0x… or name.eth").fill(to);
  await page.locator("input.amount").fill(amount);
  await page.getByText("Review").tap();
  const go = page.locator(".confirm .btn-green");
  await go.waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500); // the quote
  const line = page.locator(".line", { hasText: "Signed by" });
  if (keys) {
    await line.locator(".pill", { hasText: keys }).tap(); // pick another way to sign
    await page.waitForTimeout(1500); // its quote
  }
  await page.screenshot({ path: `${OUT}/${shot}-review.png` });
  // the chosen way to sign (a pressed-in pill when there's a choice)
  const signedBy = (await line.locator(".pill.on").count()) ? await line.locator(".pill.on").textContent() : (await line.textContent()).replace(/^Signed by/, "");
  await go.tap({ timeout: 90000 }); // Sign is off until the fee is read
  await page.getByRole("heading", { name: "Executed", exact: true }).waitFor({ timeout: 90000 }).catch(async e => {
    console.log("on screen:", await page.locator(".err").allTextContents());
    await page.screenshot({ path: `${OUT}/${shot}-error.png` });
    throw e;
  });
  await page.screenshot({ path: `${OUT}/${shot}-sent.png` });
  await page.getByText("Done").tap();
  await page.waitForTimeout(13000);
  return signedBy;
}

const BOB = rand();
await send(BOB, "USDC", "25", "s3");
ok(usdcOf(BOB) === 25_000_000n, "first send arrived (deploy + send, one Face ID)");
ok(cast(`code ${acct.address}`).length > 4, "the first send deployed the Safe");
const fee1 = 2000_000_000n - 25_000_000n - usdcOf(acct.address);
ok(fee1 > 0n && fee1 < 5_000_000n, `relay fee paid in USDC: ${Number(fee1) / 1e6} (the fork runs at ~1 gwei; real Base ~0.01)`);
ok(cast(`call ${RECOVERY} "isGuardian(address,address)(bool)" ${acct.address} ${DAO}`) === "true", "DAO recovery is on from the first setup");

await send(BOB, "ETH", "0.001", "s4");
ok(BigInt(cast(`balance ${BOB}`)) > 0n, "ETH send arrived (fee in ETH)"); // the amount box is in dollars now: "0.001" is $0.001

// ---------------------------------------------------------------- swaps (level 1: Face ID alone)
async function swap(fromSym, amount, toSym, via, shot) {
  await page.evaluate(v => localStorage.setItem("iws.swapVia", v), via); // force one source, to test both
  await page.locator(".balance .btn", { hasText: "Apps" }).tap(); // Swap is the first app (no Swap button on Home)
  await page.locator(".apps .asset", { has: page.locator(".sym", { hasText: /^Swap$/ }) }).tap();
  // From: a select box with a filter
  const fromSel = page.locator(".swap .field").first().locator(".pill.select");
  if (!((await fromSel.textContent()) || "").includes(fromSym)) {
    await fromSel.tap();
    await page.getByPlaceholder(/Type to filter|Search any coin/).fill(fromSym.toLowerCase());
    await page.screenshot({ path: `${OUT}/${shot}-from.png` });
    await page.locator(".swap .picker .pill", { has: page.locator("b", { hasText: new RegExp(`^${fromSym}$`) }) }).first().tap();
  }
  await page.locator(".swap input.amount").fill(amount);
  // To: network select + token select (a filter, or Custom: paste a contract address)
  const toSel = page.locator(".swap .pair .pill.select").nth(1);
  await toSel.tap();
  if (toSym.startsWith("0x")) {
    await page.getByText("Custom: paste a contract address").tap();
    await page.getByPlaceholder(/Coin.s contract on/).fill(toSym);
  } else {
    await page.getByPlaceholder(/Type to filter|Search any coin/).fill(toSym.toLowerCase());
    await page.locator(".swap .picker .pill", { has: page.locator("b", { hasText: new RegExp(`^${toSym}$`) }) }).first().tap();
  }
  await page.screenshot({ path: `${OUT}/${shot}-to.png` });
  await page.locator(".swap .confirm:not(.pending)").waitFor({ timeout: 30000 }); // the card stops being blank once there is a route
  await page.waitForFunction(() => !document.querySelector(".go-swap")?.disabled, null, { timeout: 30000 });
  const how = await page.locator(".swap .via").textContent();
  await page.screenshot({ path: `${OUT}/${shot}-swap.png` });
  await page.locator(".go-swap").tap();
  await page.getByText("Executed", { exact: true }).waitFor({ timeout: 90000 }).catch(async e => {
    console.log("on screen:", await page.locator(".err").allTextContents());
    await page.screenshot({ path: `${OUT}/${shot}-error.png` });
    throw e;
  });
  await page.screenshot({ path: `${OUT}/${shot}-swapped.png` });
  await page.getByText("Done").tap();
  await page.evaluate(() => localStorage.removeItem("iws.swapVia"));
  await page.waitForTimeout(13000);
  return how;
}
if (!process.env.SKIP_SWAPS) {
  const u0 = usdcOf(acct.address), e0 = BigInt(cast(`balance ${acct.address}`));
  const how = await swap("USDC", "100", "ETH", "uniswap", "s4a");
  const u1 = usdcOf(acct.address), e1 = BigInt(cast(`balance ${acct.address}`));
  ok(/Uniswap/.test(how) && u0 - u1 >= 100_000_000n && u0 - u1 < 102_000_000n && e1 > e0, `swap via Uniswap: 100 USDC → ${Number(e1 - e0) / 1e18} ETH (${how})`);
  // SKIP_LIFI=1: LI.FI's live route sometimes reverts on a fork (solver/RFQ state the fork doesn't have)
  if (!process.env.SKIP_LIFI) {
    // the amount box is in dollars: "2" is $2 of ETH (this asked for 0.002 ETH's worth and got "0.002", $0.002, right)
    const how2 = await swap("ETH", "2", USDC, "lifi", "s4b"); // USDC picked as a custom (pasted) token
    const u2 = usdcOf(acct.address), e2 = BigInt(cast(`balance ${acct.address}`));
    ok(/LI\.FI/.test(how2) && e1 > e2 && u2 - u1 > 1_850_000n && u2 - u1 < 2_050_000n, `swap via LI.FI: $2 of ETH → ${Number(u2 - u1) / 1e6} USDC (${how2})`);
  }
  ok(cast(`call ${USDC} "allowance(address,address)(uint256)" ${acct.address} 0x2626664c2603336E57B271c5C0b26F421741e481`) === "0", "no allowance left behind");
}

// ---------------------------------------------------------------- level 2: the wedgie (no hot wallet since 10-14)
// Settings → Edit signers → Add a wedgie → Find my wedgie (once per browser) → Add it as a signer → Sign.
// It starts at 1 of 2 (Austin 11-06); `both` taps + for 2 of 2, so big sends need the wedgie.
const owners = w => cast(`call ${w} "getOwners()(address[])"`).replace(/[\[\]\s]/g, "").split(",").filter(Boolean);
const until = async (fn, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 1500))) if (fn()) return true;
  return false;
};
async function addWedgie(p, both, who = acct.address) {
  const n0 = owners(who).length;
  await p.getByText("Edit signers").tap();
  await p.getByRole("button", { name: "Add a wedgie" }).tap();
  const add = p.getByText("Add it as a signer");
  const find = p.getByText("Find my wedgie");
  await add.or(find).first().waitFor({ timeout: 20000 });
  if (!(await add.count())) await find.tap();
  await add.waitFor({ timeout: 20000 });
  if (both) await p.getByRole("button", { name: "More", exact: true }).tap();
  await add.tap();
  // the confirm names the wedgie's own address (audit 11-13): the one to hold against its screen
  const sign = p.getByRole("button", { name: "Sign", exact: true });
  await sign.waitFor({ timeout: 60000 });
  await p.waitForTimeout(2500); // WhatItDoes lands
  ok((await p.getByText("On its screen:").count()) > 0, "add wedgie: the confirm shows its address, to check against the wedgie's screen");
  await p.screenshot({ path: `${OUT}/s4b-add-wedgie-confirm.png`, fullPage: true });
  await sign.tap();
  await until(() => owners(who).length > n0, 90000);
  await p.getByText("It isn't a signer on this network yet.").waitFor({ state: "hidden", timeout: 90000 }); // the page reads it
  await p.waitForTimeout(6000);
}
// a waiting tx's sheet (Face ID has signed): the wedgie signs, then Execute
async function wedgieThenExecute(p) {
  const sheet = p.locator(".sheet").last();
  await sheet.getByRole("button", { name: "Sign", exact: true }).tap();
  await sheet.getByRole("button", { name: "Execute", exact: true }).tap({ timeout: 60000 });
  await sheet.getByText("✓ Executed").waitFor({ timeout: 90000 });
  await p.keyboard.press("Escape");
  await p.waitForTimeout(13000);
}
// a send over the daily budget on a 2 of 2 wallet: Face ID on the Send sheet, then the tx's own sheet
async function sendBig(p, to, amount, shot) {
  await p.locator('.asset[aria-label="Send USDC"]').first().tap();
  await p.getByPlaceholder("0x… or name.eth").fill(to);
  await p.locator("input.amount").fill(amount);
  await p.getByText("Review").tap();
  const go = p.locator(".confirm .btn-green");
  await go.waitFor({ timeout: 15000 });
  await p.waitForTimeout(1500);
  const signedBy = await p.locator(".line", { hasText: "Signed by" }).textContent();
  await go.tap();
  await p.getByText(/^Sign · 1 of 2$/).first().waitFor({ timeout: 60000 });
  await p.screenshot({ path: `${OUT}/${shot}-waiting.png` });
  await wedgieThenExecute(p);
  return signedBy;
}
// a change that needs the owners: on a 2 of 2 wallet Face ID signs and the tx's sheet opens for the wedgie
async function maybeWedgie(p) {
  if (await p.getByText(/^Sign · 1 of 2$/).first().waitFor({ timeout: 20000 }).then(() => true, () => false)) await wedgieThenExecute(p);
}
// Settings (open) → recovery → Edit / learn more → Add a guardian → Sign
async function addGuardian(p, g) {
  await p.getByText("Edit / learn more").tap();
  const box = p.getByPlaceholder("Add a recovery address: 0x… or name.eth");
  const add = p.locator(".row", { has: box }).getByRole("button", { name: "Add", exact: true });
  ok(await add.isDisabled(), "guardian: Add is off until there's an address");
  await box.fill(g);
  await p.waitForTimeout(1500);
  await add.tap();
  await p.getByRole("button", { name: "Sign", exact: true }).first().tap({ timeout: 60000 });
  await maybeWedgie(p);
}
await page.locator(".fab-settings").tap();
ok((await page.getByText("Connect and add", { exact: true }).count()) === 0, "Keys offers no hot wallet");
await addWedgie(page, true);
await page.screenshot({ path: `${OUT}/s5-level2.png`, fullPage: true });
ok(cast(`call ${acct.address} "getThreshold()(uint256)"`) === "2", "threshold 2 with the wedgie (2 of 2 picked)");
ok(cast(`call ${acct.address} "getOwners()(address[])"`).split(",").length === 2, "2 owners: Instant + the wedgie");
ok(on(acct.address, R14) && on(acct.address, R60) && !on(acct.address, RECOVERY), "pairing the wedgie: 14 + 60-day recovery on, 7-day off");
ok(guardians(acct.address, R60) === `[${DAO.toLowerCase()}]`, "the DAO is on 60 days");
ok(guardians(acct.address, R14) === "[]" && guardians(acct.address, RECOVERY) === "[]", "nobody on 14 days yet; the 7-day module emptied");
await page.keyboard.press("Escape");
await page.waitForTimeout(1000);

let w1 = wedgieSigns;
const CAROL = rand();
const by1 = await send(CAROL, "USDC", "40", "s6");
ok(usdcOf(CAROL) === 40_000_000n && /daily limit/.test(by1) && wedgieSigns === w1, `within the budget: Face ID alone (${by1})`);
const DAVE = rand();
const by2 = await sendBig(page, DAVE, "300", "s7");
ok(usdcOf(DAVE) === 300_000_000n && /then the wedgie/.test(by2) && wedgieSigns === w1 + 1, `over the budget: Face ID, then the wedgie (${by2})`);

// ---------------------------------------------------------------- level 3: paper becomes the recovery
const paper = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a").address; // anvil #2
await page.locator(".fab-settings").tap();
await addGuardian(page, paper);
await until(() => cast(`call ${R14} "isGuardian(address,address)(bool)" ${acct.address} ${paper}`) === "true", 60000);
await page.screenshot({ path: `${OUT}/s8-guardian.png`, fullPage: true });
ok(cast(`call ${R14} "isGuardian(address,address)(bool)" ${acct.address} ${paper}`) === "true", "paper is the recovery address");
ok(guardians(acct.address, R60) === `[${DAO.toLowerCase()}]`, "the DAO stays on 60 days");
await page.keyboard.press("Escape");
await page.waitForTimeout(1000);

// ---------------------------------------------------------------- a recovery someone else starts: alert + cancel
const thief = rand();
cast(`rpc anvil_impersonateAccount ${paper}`);
cast(`rpc anvil_setBalance ${paper} 0xde0b6b3a7640000`); // 1 ETH
execSync(`cast send ${R14} "confirmRecovery(address,address[],uint256,bool)" ${acct.address} "[${thief}]" 1 true --unlocked --from ${paper} --rpc-url ${RPC}`, { stdio: "ignore" });
await page.waitForTimeout(14000);
await page.screenshot({ path: `${OUT}/s10-recovery-alert.png` });
ok(await page.getByText("Someone is recovering this wallet").isVisible(), "the app shows the recovery alert");
await page.getByRole("button", { name: "Cancel it" }).tap();
await page.getByRole("button", { name: "Sign to cancel it" }).tap();
await maybeWedgie(page);
await page.waitForTimeout(25000);
const req = cast(`call ${R14} "getRecoveryRequest(address)((uint256,uint256,uint64,address[]))" ${acct.address}`);
ok(/^\(0, 0, 0/.test(req), `recovery cancelled (${req.slice(0, 40)})`);
// the DAO starts one (60 days): the alert, and the cancel goes to the 60-day module
cast(`rpc anvil_impersonateAccount ${DAO}`);
cast(`rpc anvil_setBalance ${DAO} 0xde0b6b3a7640000`);
execSync(`cast send ${R60} "confirmRecovery(address,address[],uint256,bool)" ${acct.address} "[${thief}]" 1 true --unlocked --from ${DAO} --rpc-url ${RPC}`, { stdio: "ignore" });
await page.waitForTimeout(14000);
ok(await page.getByText("Someone is recovering this wallet").isVisible(), "the app shows the DAO's recovery");
await page.getByRole("button", { name: "Cancel it" }).tap();
await page.getByRole("button", { name: "Sign to cancel it" }).tap();
await maybeWedgie(page);
await page.waitForTimeout(25000);
const req60 = cast(`call ${R60} "getRecoveryRequest(address)((uint256,uint256,uint64,address[]))" ${acct.address}`);
ok(/^\(0, 0, 0/.test(req60), `the DAO's recovery cancelled (${req60.slice(0, 40)})`);

// ---------------------------------------------------------------- log in again on a "new device"
await page.evaluate(() => localStorage.clear());
await page.goto(`${APP}/`);
await page.getByText("Select existing passkey").tap();
await page.getByText("Apps", { exact: true }).waitFor({ timeout: 30000 });
const again = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
ok(again.address === acct.address, "logged back in to the same wallet");
await page.screenshot({ path: `${OUT}/s11-relogin.png` });

// ---------------------------------------------------------------- the phone is lost: a new device recovers the wallet
const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
ctx2.setDefaultNavigationTimeout(120000); // a dev server under load compiles slowly
watch(ctx2);
await ctx2.addInitScript(fakeKeys, hot.address);
const page2 = await ctx2.newPage();
await page2.exposeFunction("__hotSign", async json => {
  const t = JSON.parse(json);
  delete t.types.EIP712Domain;
  return hot.signTypedData(t);
});
await page2.exposeFunction("__fakeWedgie", fakeWedgie);
page2.on("pageerror", e => console.log("pageerror2", e.message));
const cdp2 = await ctx2.newCDPSession(page2);
await cdp2.send("WebAuthn.enable");
await cdp2.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
});
await page2.goto(`${APP}/`);
await page2.getByText("Recover a wallet").tap();
await page2.getByPlaceholder("Your wallet: 0x… or name.eth").fill(acct.address);
await page2.getByRole("button", { name: "Make a new signer" }).tap();
await page2.getByText("Waiting for recovery").waitFor({ timeout: 30000 });
await page2.screenshot({ path: `${OUT}/s12-waiting-for-recovery.png` });
const acct2 = await page2.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
ok(acct2.address === acct.address && acct2.burnerSigner !== acct.burnerSigner, "new phone: same wallet, new key");
// the paper seed (the recovery address) starts it, 7 days pass, anyone finishes it
execSync(`cast send ${R14} "confirmRecovery(address,address[],uint256,bool)" ${acct.address} "[${acct2.burnerSigner}]" 1 true --unlocked --from ${paper} --rpc-url ${RPC}`, { stdio: "ignore" });
cast("rpc evm_increaseTime 604801"); // 7 days: not enough on 14
cast("rpc evm_mine");
ok(execSync(`cast send ${R14} "finalizeRecovery(address)" ${acct.address} --unlocked --from ${paper} --rpc-url ${RPC} 2>&1 || true`, { encoding: "utf8" }).match(/revert|error/i) !== null, "after 7 days a 14-day recovery can't finish yet");
cast("rpc evm_increaseTime 604801");
cast("rpc evm_mine");
execSync(`cast send ${R14} "finalizeRecovery(address)" ${acct.address} --unlocked --from ${paper} --rpc-url ${RPC}`, { stdio: "ignore" });
ok(cast(`call ${acct.address} "getOwners()(address[])"`).toLowerCase() === `[${acct2.burnerSigner.toLowerCase()}]`, "recovery finished: the new key is the only owner");
await page2.waitForTimeout(14000);
ok(!(await page2.getByText("Waiting for recovery").isVisible()), "the new phone sees it's an owner");
const FRANK = rand();
await page2.locator('.asset[aria-label="Send USDC"]').first().tap();
await page2.getByPlaceholder("0x… or name.eth").fill(FRANK);
await page2.locator("input.amount").fill("7");
await page2.getByText("Review").tap();
await page2.locator(".confirm .btn-green").waitFor({ timeout: 15000 });
await page2.waitForTimeout(1500);
await page2.locator(".confirm .btn-green").tap({ timeout: 90000 });
await page2.getByRole("heading", { name: "Executed", exact: true }).waitFor({ timeout: 90000 }).catch(async e => {
  console.log("on screen:", await page2.locator(".err").allTextContents());
  throw e;
});
ok(usdcOf(FRANK) === 7_000_000n, "the recovered wallet sends from the new phone (its signer deployed on the way)");
await page2.getByText("Done").tap();
await page2.waitForTimeout(13000);
ok(await page2.getByText("Turn off the old phone's daily limit").isVisible(), "the new phone is told the lost phone still has a budget");
const rolesAddr = cast(`call ${acct.address} "getModulesPaginated(address,uint256)(address[],address)" 0x0000000000000000000000000000000000000001 10`);
await page2.getByRole("button", { name: "Turn it off" }).tap();
await page2.getByRole("button", { name: "Sign to turn it off" }).tap();
await page2.waitForTimeout(20000);
const modsAfter = cast(`call ${acct.address} "getModulesPaginated(address,uint256)(address[],address)" 0x0000000000000000000000000000000000000001 10`);
const rolesOf = rolesAddr.match(/0x[0-9a-fA-F]{40}/g).find(m => ![R14, R60].map(x => x.toLowerCase()).includes(m.toLowerCase()));
const members = cast(`call ${rolesOf} "getModulesPaginated(address,uint256)(address[],address)" 0x0000000000000000000000000000000000000001 10`);
ok(!members.toLowerCase().includes(acct.burnerSigner.toLowerCase().slice(2)), `the lost phone is out of the budget (${members.slice(0, 50)})`);
ok(modsAfter === rolesAddr, "Roles stays on, ready for this phone");
// and the recovered phone can level up again (Roles exists: no second deploy), with a new wedgie
newWedgie();
await page2.locator(".fab-settings").tap();
await addWedgie(page2, true);
const errs2 = await page2.locator(".err").allTextContents();
if (errs2.length) console.log("on screen:", errs2);
await page2.screenshot({ path: `${OUT}/s14-recovered-levelup.png`, fullPage: true });
ok(cast(`call ${acct.address} "getThreshold()(uint256)"`) === "2", "the recovered wallet adds a wedgie again");
const members2 = cast(`call ${rolesOf} "getModulesPaginated(address,uint256)(address[],address)" 0x0000000000000000000000000000000000000001 10`);
ok(members2.toLowerCase().includes(acct2.burnerSigner.toLowerCase().slice(2)), "the new phone has the budget now");
await page2.screenshot({ path: `${OUT}/s13-recovered-sent.png` });

// ---------------------------------------------------------------- any order: a new wallet sets its own recovery first, then the wedgie
await page.close();
newWedgie();
page = await ctx.newPage();
page.on("pageerror", e => console.log("pageerror3", e.message));
await page.exposeFunction("__hotSign", hotSign);
await page.exposeFunction("__fakeWedgie", fakeWedgie);
const cdp3 = await ctx.newCDPSession(page);
await cdp3.send("WebAuthn.enable");
await cdp3.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
});
await page.goto(`${APP}/`);
await page.evaluate(() => localStorage.clear());
await page.goto(`${APP}/`);
await page.getByText("Create wallet").tap();
await page.getByText("Apps", { exact: true }).waitFor({ timeout: 20000 });
const acct3 = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
setUsdc(acct3.address, 2000_000_000n);
cast(`rpc anvil_setBalance ${acct3.address} 0x2386f26fc10000`);
await page.waitForTimeout(13000);
const lvl = async () => (await page.locator(".signer-groups").textContent()).replace(/\s/g, "").replace("of", "/");
ok((await lvl()) === "1/1", "a new wallet: 1/1 (not set up yet: what it will be)");
await page.locator(".fab-settings").tap();
await addGuardian(page, paper);
await page.waitForTimeout(25000);
ok(cast(`call ${R14} "isGuardian(address,address)(bool)" ${acct3.address} ${paper}`) === "true", "recovery first (Face ID alone, deploys the wallet too)");
let w0 = wedgieSigns;
await addWedgie(page, true, acct3.address);
const errs3 = await page.locator(".err").allTextContents();
if (errs3.length) console.log("on screen:", errs3);
await page.screenshot({ path: `${OUT}/s15-recovery-then-wedgie.png`, fullPage: true });
ok(cast(`call ${acct3.address} "getThreshold()(uint256)"`) === "2" && wedgieSigns === w0, "then the wedgie: threshold 2, Face ID alone signed it");
ok(guardians(acct3.address, R14) === `[${paper.toLowerCase()}]` && on(acct3.address, R14), "the own recovery address carries over to 14 days");
ok(guardians(acct3.address, R60) === `[${DAO.toLowerCase()}]` && !on(acct3.address, RECOVERY), "and the DAO comes back on 60 days");
await page.keyboard.press("Escape");
await page.waitForTimeout(1000);
ok((await lvl()) === "2/2", "Instant + wedgie: 2/2");
const GUS = rand();
const by4 = await send(GUS, "USDC", "30", "s16");
ok(usdcOf(GUS) === 30_000_000n && /daily limit/.test(by4) && wedgieSigns === w0, "within the budget: Face ID alone");
const HAL = rand();
const by5 = await sendBig(page, HAL, "300", "s17");
ok(usdcOf(HAL) === 300_000_000n && /then the wedgie/.test(by5) && wedgieSigns === w0 + 1, "over the budget: Face ID, then the wedgie");
await page.screenshot({ path: `${OUT}/s18-any-order-done.png` });

ok(!ugly.size, `no doubled ⚠️, no raw amount${ugly.size ? ": " + [...ugly].join(" | ") : ""}`);
await browser.close();
console.log(fails ? `${fails} FAILED` : "ALL PASS");
process.exit(fails ? 1 : 0);
