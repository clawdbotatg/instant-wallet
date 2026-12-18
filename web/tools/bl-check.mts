// Checks lib/bl/core.ts against the chain, end to end, with a software passkey shaped like a browser's.
// Needs the Bootloader contracts at their CREATE2 addresses (bootloader-lab: scripts/deployBootloader.mjs).
//   npx tsx tools/bl-check.mts [rpc]          (default http://127.0.0.1:8545, a mainnet fork)
import { p256 } from "@noble/curves/nist.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  type Address,
  type Hex,
  createPublicClient,
  createWalletClient,
  erc20Abi,
  hashMessage,
  http,
  keccak256,
  maxUint160,
  parseAbi,
  parseEther,
  toBytes,
  toHex,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { mainnet } from "viem/chains";
import {
  BL,
  blAbi,
  blAddress,
  executeData,
  executeHash,
  frame,
  installData,
  installHash,
  messageHash,
  passkeySigner,
  signersHash,
  typedHash,
  typedSignature,
} from "../lib/bl/core";
import { buildWebAuthnAuth, bytesToBase64url, bytesToHex, encodeWebAuthnSignature } from "../lib/webauthn";

const rpc = process.argv[2] || "http://127.0.0.1:8545";
const pub = createPublicClient({ transport: http(rpc) });
const chainId = await pub.getChainId();
let bad = 0;
const ok = (name: string, pass: boolean, detail = "") => {
  if (!pass) bad++;
  console.log(`${pass ? "ok  " : "BAD "} ${name}${detail ? "  " + detail : ""}`);
};

for (const [k, a] of Object.entries(BL)) {
  const code = await pub.getCode({ address: a as Address });
  ok(`${k} deployed`, !!code && code !== "0x", a);
}

// a software passkey, signing the way a browser does
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const pk = toBytes(toHex(BigInt(keccak256(toBytes(`bl-check ${Date.now()}`))) % N, { size: 32 }));
const point = p256.getPublicKey(pk, false);
const qx = bytesToHex(point.slice(1, 33));
const qy = bytesToHex(point.slice(33));
function passkeySign(digest: Hex): Hex {
  const authData = new Uint8Array([...sha256(new TextEncoder().encode("instantwallet.io")), 0x05, 0, 0, 0, 1]);
  const json = `{"type":"webauthn.get","challenge":"${bytesToBase64url(toBytes(digest))}","origin":"https://instantwallet.io","crossOrigin":false}`;
  const msg = sha256(new Uint8Array([...authData, ...sha256(new TextEncoder().encode(json))]));
  const sig = p256.sign(msg, pk, { prehash: false, format: "compact", lowS: false });
  return encodeWebAuthnSignature(buildWebAuthnAuth(authData, json, bytesToHex(sig.slice(0, 32)), bytesToHex(sig.slice(32))));
}

const initial = [passkeySigner(qx, qy)];
const account = blAddress(initial);
const onchain = await pub.readContract({ address: BL.factory, abi: blAbi, functionName: "getAddress", args: [initial, 0n] });
ok("address math matches the factory", account.toLowerCase() === onchain.toLowerCase(), account);

// the relay: a fresh key (anvil's well-known keys carry 7702 code on a mainnet fork)
const relayKey = generatePrivateKey();
const relay = createWalletClient({ account: privateKeyToAccount(relayKey), chain: { ...mainnet, id: chainId }, transport: http(rpc) });
await pub.request({ method: "anvil_setBalance" as any, params: [relay.account.address, toHex(parseEther("10"))] as any });
await relay.sendTransaction({ to: account, value: parseEther("1") }).then(h => pub.waitForTransactionReceipt({ hash: h }));
ok("funded before it exists", (await pub.getBalance({ address: account })) === parseEther("1"));

// 1. install: one Face ID, relay deploys and hands off
const install = await relay.sendTransaction({
  to: BL.factory,
  data: installData(initial, frame([passkeySign(installHash(chainId, account, initial, relay.account.address))])),
});
const r1 = await pub.waitForTransactionReceipt({ hash: install });
const impl = await pub.getStorageAt({ address: account, slot: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc" });
ok("install", r1.status === "success" && impl?.toLowerCase().endsWith(BL.instantAccount.slice(2).toLowerCase()), `gas ${r1.gasUsed}`);

// 2. send: one Face ID, relay executes, relay fee in the same batch
const signers = signersHash(initial);
ok("signerHash", signers === (await pub.readContract({ address: account, abi: blAbi, functionName: "signerHash" })));
const bob = privateKeyToAccount(generatePrivateKey()).address;
const exec = {
  calls: [
    { to: bob, value: parseEther("0.1"), data: "0x" as Hex },
    { to: relay.account.address, value: parseEther("0.001"), data: "0x" as Hex },
  ],
  nonce: await pub.readContract({ address: account, abi: blAbi, functionName: "nonce" }),
  deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
};
const digest = executeHash(chainId, account, signers, exec);
const view = await pub.readContract({
  address: account,
  abi: blAbi,
  functionName: "executeHash",
  args: [zeroAddress, [], exec.calls.map(c => ({ target: c.to, value: c.value, data: c.data })), exec.nonce, exec.deadline],
});
ok("execute digest matches the wallet", digest === view);
const r2 = await pub.waitForTransactionReceipt({
  hash: await relay.sendTransaction({ to: account, data: executeData(exec, frame([passkeySign(digest)])) }),
});
ok("send", r2.status === "success" && (await pub.getBalance({ address: bob })) === parseEther("0.1"), `gas ${r2.gasUsed}`);

// 3. sign-in, checked the way most sites do it (viem, from a throwaway caller)
const message = "Sign in to example.com";
const signIn = frame([passkeySign(messageHash(chainId, account, message))]);
ok("viem verifyMessage", await pub.verifyMessage({ address: account, message, signature: signIn }));
ok("a different message fails", !(await pub.verifyMessage({ address: account, message: "something else", signature: signIn })));
const magic = await pub.readContract({ address: account, abi: blAbi, functionName: "isValidSignature", args: [hashMessage(message), signIn] });
ok("isValidSignature direct", magic === "0x1626ba7e");

// 4. a real Permit2 approval, signed as typed data and checked by Permit2 itself
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const;
if ((await pub.getCode({ address: PERMIT2 })) && chainId !== 1) {
  const spender = privateKeyToAccount(generatePrivateKey()).address;
  const permit = {
    domain: { name: "Permit2", chainId, verifyingContract: PERMIT2 },
    types: {
      PermitSingle: [
        { name: "details", type: "PermitDetails" },
        { name: "spender", type: "address" },
        { name: "sigDeadline", type: "uint256" },
      ],
      PermitDetails: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint160" },
        { name: "expiration", type: "uint48" },
        { name: "nonce", type: "uint48" },
      ],
    },
    primaryType: "PermitSingle",
    message: {
      details: { token: USDC, amount: 1_000_000n, expiration: 2_000_000_000, nonce: 0 },
      spender,
      sigDeadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
    },
  } as const;
  const sig = typedSignature(permit as any, frame([passkeySign(typedHash(chainId, account, permit as any))]));
  ok("viem verifyTypedData", await pub.verifyTypedData({ address: account, ...(permit as any), signature: sig }));
  const p2 = parseAbi([
    "struct PermitDetails { address token; uint160 amount; uint48 expiration; uint48 nonce; }",
    "struct PermitSingle { PermitDetails details; address spender; uint256 sigDeadline; }",
    "function permit(address owner, PermitSingle permitSingle, bytes signature)",
    "function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
  ]);
  const r4 = await pub.waitForTransactionReceipt({
    hash: await relay.writeContract({ address: PERMIT2, abi: p2, functionName: "permit", args: [account, permit.message as any, sig] }),
  });
  const [amount] = await pub.readContract({ address: PERMIT2, abi: p2, functionName: "allowance", args: [account, USDC, spender] });
  ok("Permit2 accepts the approval on chain", r4.status === "success" && amount === 1_000_000n, `gas ${r4.gasUsed}`);
  void erc20Abi;
  void maxUint160;
}

console.log(bad ? `\n${bad} BAD` : "\nall ok");
process.exit(bad ? 1 : 0);
