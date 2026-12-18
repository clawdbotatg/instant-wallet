import { type Address, type Hex, concat, encodeAbiParameters, encodeFunctionData } from "viem";
import { publicClient } from "../chains";
import { RECOVERY_MODULES, MULTICALL3 } from "./config";
import { type Call, type Sig, abi, deploySafeCall, deploySignerCall, encodeSignatures, rolesAddress, safeMessageHash } from "./core";
import { hotSignMessage } from "./hot";
import { type Signer, type Stage, howSigns } from "./send";
import { passkeySign } from "./sign";
import { type ChainState, type SafeAccount } from "./state";
import { Wedgie, wedgieSupported } from "./wedgie";
import { signDigest } from "../passkey";
import { frame, installCall, messageHash, passkeySigner, typedHash, typedSignature } from "../bl/core";
import { installSig } from "../bl/send";

/**
 * The Safe wallet as a WalletConnect wallet (the connection itself is lib/walletconnect.ts, shared with v3):
 *   calls    → one owner-signed Safe batch (+ the relay's fee), the same keys as a big send
 *   messages → an ERC-1271 signature the Safe's fallback handler checks (Face ID, + the hot wallet when the wallet
 *              needs two keys); ERC-6492-wrapped while the Safe (or this phone's signer) isn't on that chain yet.
 *              The wedgie signs a text message (personal_sign: it shows the text, works out the hash itself);
 *              typed data it can't show yet, so it won't sign that.
 */

/** A site's calls as Safe calls. Never into the wallet's own guts: its owners, guard, modules, budget, recovery. */
export function siteCalls(safe: Address, calls: { target: Address; value: bigint; data: Hex }[]): Call[] {
  const own = [safe, rolesAddress(safe), ...RECOVERY_MODULES].map(a => a.toLowerCase());
  return calls.map(c => {
    if (own.includes(c.target.toLowerCase())) throw new Error("A site can't change your wallet's signers or settings.");
    return { to: c.target, value: c.value, data: c.data };
  });
}

/** The site's calls' own gas (each estimated from the wallet, +30%); a call that can't be estimated alone counts 300k. */
export async function siteGas(chainId: number, safe: Address, calls: Call[]): Promise<bigint> {
  const pc = publicClient(chainId);
  const each = await Promise.all(
    calls.map(c => pc.estimateGas({ account: safe, to: c.to, value: c.value, data: c.data }).catch(() => 300_000n)),
  );
  return (each.reduce((t, g) => t + g, 0n) * 13n) / 10n;
}

/** Sign `hash` (what the site asked: EIP-191 or EIP-712) for the Safe. `raw`: a personal_sign's bytes, which the
 * wedgie needs to show the text (typed data has none: the wedgie won't sign it). */
export async function signForSite(
  a: SafeAccount,
  st: ChainState,
  signers: Signer[],
  hash: Hex,
  onStage?: (s: Stage) => void,
  raw?: Hex,
  wedgie?: Wedgie | null,             // connected already, on the tap (the caller closes it)
  typedJson?: string,                  // typed data's own JSON: a Bootloader wallet signs it nested (ERC-7739)
): Promise<Hex> {
  const chainId = st.chainId;
  if (a.bl) return blSignForSite(a, st, raw, typedJson, onStage);
  const h = safeMessageHash(chainId, a.address, hash);
  const sigs: Sig[] = [];
  const face = signers.some(s => howSigns(a, st, s) === "faceid");
  const wallets = signers.filter(s => howSigns(a, st, s) === "wallet");
  const slots = signers.filter(s => howSigns(a, st, s) === "wedgie");
  if (slots.length) {
    if (!raw) throw new Error("The wedgie can't sign this kind of message yet.");
    if (!wedgieSupported()) throw new Error("With the wedgie, connect the site on your computer or in the Instant Wallet app.");
  }
  let w: Wedgie | null = null;
  try {
    if (face) {
      onStage?.("signing");
      sigs.push(await passkeySign(a.credentialId, a.burnerSigner, h));
    }
    for (const x of wallets) {
      onStage?.("signing-hot");
      sigs.push(await hotSignMessage(chainId, a.address, hash, x));
    }
    if (slots.length) {
      const ww = wedgie ?? (w = await Wedgie.connect());
      onStage?.("signing-wedgie");
      sigs.push(...(await ww.signMessage(chainId, a.address, raw!, h, slots)));
    }
  } finally {
    await w?.close();
  }
  const sig = encodeSignatures(sigs);
  // the Safe and this phone's passkey signer must exist for a site to check it: deploy them inside the signature
  const pc = publicClient(chainId);
  const pre: Call[] = [];
  if (face) {
    const code = await pc.getCode({ address: a.burnerSigner }).catch(() => undefined);
    if (!code || code === "0x") pre.push(deploySignerCall(a.qx, a.qy));
  }
  if (!st.deployed && !a.recovered) pre.push(deploySafeCall(a.burnerSigner));
  if (!pre.length) return sig;
  const deploy = encodeFunctionData({
    abi: abi.multicall3,
    functionName: "aggregate3",
    args: [pre.map(c => ({ target: c.to, allowFailure: true, callData: c.data }))],
  });
  return concat([
    encodeAbiParameters([{ type: "address" }, { type: "bytes" }, { type: "bytes" }], [MULTICALL3, deploy, sig]),
    "0x6492649264926492649264926492649264926492649264926492649264926492",
  ]);
}

/**
 * A Bootloader wallet's answer to a site (ERC-1271 through ERC-7739): Face ID over the message nested in the
 * wallet's own domain, so one signature can't be replayed on another wallet of the same key. Not set up on this
 * network yet: ERC-6492-wrapped with its install (a second Face ID, once), so a site can check it anyway.
 */
async function blSignForSite(a: SafeAccount, st: ChainState, raw: Hex | undefined, typedJson: string | undefined, onStage?: (s: Stage) => void): Promise<Hex> {
  const chainId = st.chainId;
  const typed = typedJson ? JSON.parse(typedJson) : null;
  if (!typed && !raw) throw new Error("Can't sign this kind of message.");
  const digest = typed ? typedHash(chainId, a.address, typed) : messageHash(chainId, a.address, { raw: raw! });
  onStage?.("signing");
  const { signature } = await signDigest(a.credentialId, digest);
  const framed = frame([signature]);
  const sig = typed ? typedSignature(typed, framed) : framed;
  if (st.deployed) return sig;
  const install = await installSig(chainId, a);
  const code = await publicClient(chainId).getCode({ address: a.address }).catch(() => undefined);
  const deploy = encodeFunctionData({
    abi: abi.multicall3,
    functionName: "aggregate3",
    args: [[{ ...installCall(a.address, [passkeySigner(a.qx, a.qy)], install, !!code && code !== "0x"), allowFailure: true }]],
  });
  return concat([
    encodeAbiParameters([{ type: "address" }, { type: "bytes" }, { type: "bytes" }], [MULTICALL3, deploy, sig]),
    "0x6492649264926492649264926492649264926492649264926492649264926492",
  ]);
}
