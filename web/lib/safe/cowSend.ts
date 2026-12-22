import { type Hash, zeroAddress } from "viem";
import { codeOnce } from "../chains";
import { COW_SETTLEMENT, COW_VALID_S, cowAppData, cowApproveTx, cowDigest, cowToken, cowUrl } from "./cow";
import { type Sig, encodeSignatures, execData, safeMessageHash, safeTxHash } from "./core";
import { type Signer, type Stage, Late, Stale, freshNonce, howSigns, nonceUsed } from "./send";
import { passkeySign } from "./sign";
import type { ChainState, SafeAccount } from "./state";
import type { SwapRoute, Token } from "./swap";

/**
 * The browser's half of a CoW swap (lib/safe/cow.ts): the price, then two signatures and no transaction of ours.
 * Face ID signs the approval (a Safe tx the solver runs), then the order. Nothing is sent to the relay, no fee coin
 * is needed: CoW's cost is in the price.
 */

/** Can this swap go through CoW? One network CoW is on, a coin (not the network's own), a wallet already set up
 * there, signed by this phone's passkey alone (a wedgie can't show an order yet; more signers would need a queue). */
export const cowCan = (a: SafeAccount, st: ChainState | undefined, signers: Signer[], from: Token, to: Token) =>
  !!st && st.deployed && st.threshold === 1 && signers.length === 1 && howSigns(a, st, signers[0]) === "faceid" && from.chainId === to.chainId && !!cowUrl(from.chainId) && from.address !== zeroAddress;

/** CoW's price as a route, or why not. Asked with no wallet address: CoW learns it only on a swap it wins. */
export async function cowQuote(from: Token, to: Token, amount: bigint, slippageBps: number): Promise<SwapRoute | string> {
  try {
    const r = await fetch("/api/swap/cow", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: "quote", chainId: from.chainId, sellToken: from.address, buyToken: to.address, amount: amount.toString() }),
      signal: AbortSignal.timeout(6_000), // as LI.FI gets: a slow CoW never holds the price up longer
    });
    const j = await r.json();
    if (!r.ok) return String(j.error || r.status);
    const buy = BigInt(j.buyAmount);
    return {
      via: "cow", tool: "CoW", from, to, fromAmount: amount.toString(), toAmount: buy.toString(), toAmountMin: ((buy * BigInt(10_000 - slippageBps)) / 10_000n).toString(),
      seconds: 30, gas: "0", tx: { to: COW_SETTLEMENT, data: "0x", value: "0" }, until: Date.now() + 60_000, cowFee: String(j.feeAmount),
    };
  } catch (e: any) {
    return e?.name === "TimeoutError" ? "CoW didn't answer in time" : String(e?.message || e);
  }
}

// the approval's signature, kept a few minutes: if the second Face ID is refused (a phone that wants a tap for each),
// the next tap asks only for the order
const held = new Map<string, { sig: Sig; at: number }>();

/** Sign and place the order, wait for it to fill. The hash back is the solver's transaction. */
export async function cowSend(o: { account: SafeAccount; state: ChainState; route: SwapRoute; onStage?: (s: Stage, h?: Hash) => void }): Promise<Hash> {
  const { account: a, state: st, route } = o;
  const chainId = st.chainId, stage = o.onStage ?? (() => {});
  const amount = BigInt(route.fromAmount);
  // CoW checks the order against this phone's signer on chain: a wallet set up from another device may not have it here
  const code = await codeOnce(chainId, a.burnerSigner);
  if (!code || code === "0x") throw new Error("Execute one with the fee first on this network. That sets the wallet up there.");
  const nonce = await freshNonce(chainId, a.address, st);
  const t = cowApproveTx(route.from.address, amount, nonce);
  const h = safeTxHash(chainId, a.address, t);
  stage("signing");
  const kept = held.get(h);
  const s1 = kept && Date.now() - kept.at < 5 * 60_000 ? kept.sig : await passkeySign(a.credentialId, a.burnerSigner, h);
  held.set(h, { sig: s1, at: Date.now() });
  const app = cowAppData(a.address, execData(t, encodeSignatures([s1])));
  const order = { sellToken: route.from.address, buyToken: cowToken(route.to.address), receiver: a.address, sellAmount: amount, buyAmount: BigInt(route.toAmountMin), validTo: Math.floor(Date.now() / 1000) + COW_VALID_S, appData: app.hash };
  const s2 = await passkeySign(a.credentialId, a.burnerSigner, safeMessageHash(chainId, a.address, cowDigest(chainId, order)));
  held.delete(h);
  stage("sending");
  const r = await fetch("/api/swap/cow", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "order", chainId, safe: a.address, sellToken: order.sellToken, buyToken: route.to.address, sellAmount: amount.toString(), buyAmount: order.buyAmount.toString(), validTo: order.validTo, appData: app.json, signature: encodeSignatures([s2]) }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.uid) throw new Error(j.error || "CoW didn't take the order.");
  stage("confirming");
  for (;;) {
    await new Promise(r => setTimeout(r, 3000));
    const s = await fetch(`/api/swap/cow?chainId=${chainId}&uid=${j.uid}`).then(r => r.json()).catch(() => null);
    if (s?.status === "fulfilled" && s.hash) {
      nonceUsed(chainId, a.address, nonce);
      return s.hash as Hash;
    }
    // not filled in time: the approval never ran, nothing moved
    if (s?.status === "expired" || s?.status === "cancelled") throw new Stale("The price moved before it filled. Nothing was swapped.");
    // CoW can't be reached, or it filled and has no transaction to show yet: never "nothing was swapped" on a guess
    if (Date.now() / 1000 > order.validTo + 60) throw new Late("CoW didn't say if it filled. Check Activity before you swap again.");
  }
}
