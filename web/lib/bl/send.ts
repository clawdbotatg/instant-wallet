import { type Hash, type Hex } from "viem";
import { signDigest } from "../passkey";
import { type Call, type SafeTx } from "../safe/core";
import { type Quote } from "../safe/fee";
import { startSending } from "../safe/sending";
import { type Prepared, feeCall, waitFor } from "../safe/send";
import { type SafeAccount } from "../safe/state";
import { INSTALL_ROUTE, executeHash, frame, installHash, passkeySigner, signersHash } from "./core";

/**
 * A Bootloader wallet's send (lib/bl/core.ts) through the same relay and sheets as a Safe's: the same calls, the
 * same fee call last. One Face ID per send; the first send on a network asks twice (install, then the send).
 */

const DEADLINE_S = 30n * 60n;

const keyOf = (a: SafeAccount) => [passkeySigner(a.qx, a.qy)];

/** The calls one send runs: the user's, then the relay's fee. */
const callsOf = (p: { opts: Prepared["opts"]; fee: Quote }): Call[] => [...p.opts.calls, feeCall(p.fee, p.opts.feeToken)];

/** The prepared send: `h` is what Face ID signs (InstantAccount's EIP-712 Execute). `t` is only for showing it. */
export function blSigned(p: { opts: Prepared["opts"]; t: SafeTx; fee: Quote }): Prepared {
  const a = p.opts.account;
  const deadline = BigInt(Math.floor(Date.now() / 1000)) + DEADLINE_S;
  const h = executeHash(p.opts.state.chainId, a.address, signersHash(keyOf(a)), { calls: callsOf(p), nonce: p.t.nonce, deadline });
  return { ...p, h, bl: { deadline } };
}

// the install signature, kept per network and wallet: it only says "hand this wallet to InstantAccount", so it's
// harmless to keep, and a send that failed after it doesn't ask for it again
const INSTALL = "iws.bl.install";
const installKey = (chainId: number, a: SafeAccount) => `${chainId}:${a.address.toLowerCase()}`;
function savedInstall(chainId: number, a: SafeAccount): Hex | null {
  try {
    return JSON.parse(localStorage.getItem(INSTALL) || "{}")[installKey(chainId, a)] ?? null;
  } catch {
    return null;
  }
}
function saveInstall(chainId: number, a: SafeAccount, sig: Hex) {
  try {
    const m = JSON.parse(localStorage.getItem(INSTALL) || "{}");
    localStorage.setItem(INSTALL, JSON.stringify({ ...m, [installKey(chainId, a)]: sig }));
  } catch {}
}

/** The install signature for this network: saved, or Face ID now. */
export async function installSig(chainId: number, a: SafeAccount): Promise<Hex> {
  const saved = savedInstall(chainId, a);
  if (saved) return saved;
  const { signature } = await signDigest(a.credentialId, installHash(chainId, a.address, keyOf(a), INSTALL_ROUTE));
  const sig = frame([signature]);
  saveInstall(chainId, a, sig);
  return sig;
}

/** Sign (Face ID: the send first, straight from the tap; the install after, first send only) and relay. */
export async function blSign(p: Prepared, post: (body: { chainId: number; [k: string]: unknown }) => Promise<Hash>, used: () => void): Promise<Hash> {
  const { account: a, state: st } = p.opts;
  const chainId = st.chainId;
  const stage = p.opts.onStage ?? (() => {});
  stage("signing");
  const { signature } = await signDigest(a.credentialId, p.h);
  const install = st.deployed ? undefined : await installSig(chainId, a);
  stage("sending");
  const calls = callsOf(p);
  const out = startSending(chainId, a.address, p.opts.calls);
  try {
    const hash = await post({
      chainId,
      kind: "bl",
      safe: a.address,
      key: { x: a.qx, y: a.qy },
      exec: { calls, nonce: p.t.nonce, deadline: p.bl!.deadline },
      signature: frame([signature]),
      ...(install ? { install } : {}),
    });
    out.hash(hash);
    stage("confirming", hash);
    await waitFor(chainId, hash);
    used();
    return hash;
  } finally {
    out.done();
  }
}
