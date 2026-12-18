// A Bootloader wallet end to end in a browser (lib/bl): make it with a (virtual) passkey, fund it, send twice through
// the relay. The first send installs InstantAccount (two Face IDs), the second is one.
//
//   cd web && node tools/bl-e2e.mjs [app url] [rpc] [shots dir]
//
// Needs the app running with NEXT_PUBLIC_BOOTLOADER=1 NEXT_PUBLIC_CHAINS=31337 and a relay key funded on the fork,
// and the Bootloader contracts on the fork (bootloader-lab: yarn fork, then its deploy script).
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPublicClient, http } from "viem";
import { foundry } from "viem/chains";

const APP = process.argv[2] || "http://localhost:3013";
const RPC = process.argv[3] || "http://127.0.0.1:8545";
const OUT = process.argv[4] || fs.mkdtempSync(path.join(os.tmpdir(), "bl-e2e-"));
const INSTANT_ACCOUNT = "0x8261475984cd96680f8e0f5c85cfdbe6523c2e4c";
const IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

let fails = 0;
const ok = (c, m) => {
  console.log(`${c ? "PASS" : "FAIL"} ${m}`);
  if (!c) fails++;
};
const cast = a => execSync(`cast ${a} --rpc-url ${RPC}`, { encoding: "utf8" }).trim();
const ethOf = a => BigInt(cast(`balance ${a}`));
const rand = () => "0x" + [...crypto.getRandomValues(new Uint8Array(20))].map(b => b.toString(16).padStart(2, "0")).join("");

const pc = createPublicClient({ chain: foundry, transport: http(RPC) });
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const permit = (spender, chainId) => ({
  domain: { name: "Permit2", chainId, verifyingContract: PERMIT2 },
  types: {
    EIP712Domain: [{ name: "name", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }],
    PermitSingle: [{ name: "details", type: "PermitDetails" }, { name: "spender", type: "address" }, { name: "sigDeadline", type: "uint256" }],
    PermitDetails: [{ name: "token", type: "address" }, { name: "amount", type: "uint160" }, { name: "expiration", type: "uint48" }, { name: "nonce", type: "uint48" }],
  },
  primaryType: "PermitSingle",
  message: { details: { token: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", amount: "1000000", expiration: "1900000000", nonce: "0" }, spender, sigDeadline: "1900000000" },
});

const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const page = await ctx.newPage();
page.on("pageerror", e => console.log("pageerror", e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
});
let asks = 0;
cdp.on("WebAuthn.credentialAsserted", () => asks++);

try {
  await page.goto(`${APP}/`);
  await page.getByText("Create wallet").tap();
  await page.getByText("Deposit", { exact: true }).waitFor({ timeout: 30000 });
  const acct = await page.evaluate(() => JSON.parse(localStorage.getItem("iws.account")));
  ok(acct.bl === true, `a Bootloader wallet: ${acct.address}`);
  ok(cast(`code ${acct.address}`) === "0x", "nothing on chain yet");
  cast(`rpc anvil_setBalance ${acct.address} 0xde0b6b3a7640000`); // 1 ETH
  await page.reload();
  await page.screenshot({ path: `${OUT}/0-home.png` });

  const send = async (to, amount, shot) => {
    await page.locator(".asset", { has: page.locator(".sym", { hasText: /^ETH$/ }) }).first().tap();
    await page.getByPlaceholder("0x… or name.eth").fill(to);
    await page.locator("input.amount").fill(amount);
    await page.getByText("Review").tap();
    await page.locator(".confirm .btn-green:not([disabled])").waitFor({ timeout: 30000 });
    await page.screenshot({ path: `${OUT}/${shot}-review.png` });
    const before = asks;
    await page.locator(".confirm .btn-green").tap();
    await page.getByRole("heading", { name: "Executed", exact: true }).waitFor({ timeout: 90000 }).catch(async e => {
      console.log("on screen:", await page.locator(".err").allTextContents());
      await page.screenshot({ path: `${OUT}/${shot}-error.png` });
      throw e;
    });
    await page.screenshot({ path: `${OUT}/${shot}-sent.png` });
    await page.getByText("Done").tap();
    await page.waitForTimeout(2000);
    return asks - before;
  };

  // a site asks through the extension (lib/extension.ts): the same card as WalletConnect; the answer comes back here
  const ask = async (method, params, shot) => {
    const rid = `r${Date.now()}`;
    const answer = page.evaluate(
      rid => new Promise(res => window.addEventListener("message", e => e.data?.__iwx === "res" && e.data.rid === rid && res(e.data))),
      rid,
    );
    await page.evaluate(m => window.postMessage(m, location.origin), { __iwx: "req", rid, origin: "https://app.example", method, params, chainId: 31337 });
    await page.locator(".confirm .btn-green:not([disabled])").waitFor({ timeout: 30000 });
    await page.screenshot({ path: `${OUT}/${shot}-ask.png` });
    const before = asks;
    await page.locator(".confirm .btn-green").tap();
    const a = await answer;
    await page.waitForTimeout(1000);
    return { ...a, faceIds: asks - before };
  };
  const text = "Sign in to app.example";
  const hi = await ask("personal_sign", [`0x${Buffer.from(text).toString("hex")}`, acct.address], "s1");
  ok(!hi.error && hi.faceIds === 2, `sign-in before it's on chain: ${hi.faceIds} Face IDs (install + message) ${hi.error?.message ?? ""}`);
  ok(await pc.verifyMessage({ address: acct.address, message: text, signature: hi.result }), "a site checks it (ERC-6492)");
  ok(!(await pc.verifyMessage({ address: acct.address, message: "something else", signature: hi.result })), "not for another message");
  ok(cast(`code ${acct.address}`) === "0x", "signing put nothing on chain");

  const BOB = rand();
  const n1 = await send(BOB, "0.01", "1");
  ok(ethOf(BOB) === 10n ** 16n, "first send arrived");
  ok(cast(`storage ${acct.address} ${IMPL_SLOT}`).toLowerCase().endsWith(INSTANT_ACCOUNT.slice(2)), "InstantAccount installed");
  ok(n1 === 1, `first send: ${n1} Face ID (the install was signed at sign-in)`);

  const CAROL = rand();
  const n2 = await send(CAROL, "0.02", "2");
  ok(ethOf(CAROL) === 2n * 10n ** 16n, "second send arrived");
  ok(n2 === 1, `second send: ${n2} Face ID`);
  ok(BigInt(cast(`call ${acct.address} "nonce()(uint256)"`)) === 2n, "nonce is 2");

  const typed = permit(rand(), 31337);
  const ty = await ask("eth_signTypedData_v4", [acct.address, JSON.stringify(typed)], "s2");
  ok(!ty.error && ty.faceIds === 1, `typed data (Permit2): ${ty.faceIds} Face ID ${ty.error?.message ?? ""}`);
  const { EIP712Domain: _, ...types } = typed.types;
  ok(await pc.verifyTypedData({ address: acct.address, ...typed, types, signature: ty.result }), "a site checks the typed data (ERC-7739)");
  const hi2 = await ask("personal_sign", [`0x${Buffer.from(text).toString("hex")}`, acct.address], "s3");
  ok(await pc.verifyMessage({ address: acct.address, message: text, signature: hi2.result }), "sign-in on chain: checks");

  const DAVE = rand();
  const tx = await ask("eth_sendTransaction", [{ from: acct.address, to: DAVE, value: "0x2386f26fc10000" }], "s4");
  ok(!tx.error && tx.faceIds === 1, `a site's transaction: ${tx.faceIds} Face ID ${tx.error?.message ?? ""}`);
  await pc.waitForTransactionReceipt({ hash: tx.result });
  ok(ethOf(DAVE) === 10n ** 16n, "it arrived");

  await page.locator(".fab-settings").tap();
  await page.waitForTimeout(4000);
  await page.screenshot({ path: `${OUT}/9-settings.png`, fullPage: true });
} catch (e) {
  console.log("FAIL", e.message.split("\n")[0]);
  fails++;
} finally {
  await browser.close();
  console.log(`${fails ? `${fails} FAILED` : "all ok"} (shots: ${OUT})`);
  process.exit(fails ? 1 : 0);
}
