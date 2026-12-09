import { type Hex, encodeAbiParameters, encodeFunctionData, keccak256 } from "viem";
import { assertChallenge } from "../../passkey";
import { NO_PRF, isPQ } from "../../pq";
import { type Call, SENTINEL, abi, encodeSignatures, encodeWebAuthn, selfCall } from "../core";
import { toWebAuthnSig } from "../sign";
import { type ChainState, type SafeAccount, hasPasskey } from "../state";
import { pqSignTied } from "./client";
import { type PQKey, encodeBoth, pqSignerAddress } from "./lean";

/**
 * EXPERIMENTAL, UNAUDITED: upgrading a wallet to a post-quantum signer (docs/PQ.md). The wallet stays: same address,
 * same money. On one network its owner, the passkey's signer, is swapped for the both-keys signer (BothSigner): the
 * same passkey AND a leanSPHINCS key made from the passkey's secret. Other networks keep the passkey's signer.
 *
 * It can't lock the wallet: the same transaction that swaps the owner asks the wallet to check a signature by the
 * new owner (Safe's checkNSignatures). If the new signer can't sign, the whole transaction fails and nothing changes.
 */

/** Where the upgrade is offered. Ethereum first (Austin, 12-09). Base too while this is only on the staging site: a
 * try there costs cents. Take Base out before this goes to instantwallet.io, unless Austin says otherwise. */
export const UPGRADE_CHAINS = [1, 8453];
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** This wallet can be upgraded on st's network now. For now a wallet with one signer, its passkey: with a daily
 * limit, a wedgie or other signers there is more to move than the owner, and that isn't built. */
export const canUpgrade = (a: SafeAccount, st: ChainState | undefined): boolean =>
  isPQ() && !!st && UPGRADE_CHAINS.includes(st.chainId) && hasPasskey(a) && !a.watch && st.deployed && !st.pq && st.threshold === 1 && st.owners.length === 1 && eq(st.owners[0], a.burnerSigner) && !st.roles;
/** Upgraded here: the owner is this passkey's both-keys signer. */
export const upgraded = (st: ChainState | undefined) => !!st?.pq;

/** What the new owner signs to show it can: any bytes do, these say what they are for. */
const proofData = (chainId: number, a: SafeAccount, nonce: bigint): Hex =>
  encodeAbiParameters([{ type: "string" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }], ["Instant Wallet: post-quantum upgrade", BigInt(chainId), a.address, nonce]);

/**
 * The first Face ID: makes the leanSPHINCS key and the new owner's first signature. Gives the key and the calls
 * for the wallet's own transaction (the second Face ID, by the old owner, through the normal send):
 *   1. swapOwner(the passkey's signer -> the both-keys signer)
 *   2. checkNSignatures(the proof, signed by the both-keys signer): fails the whole transaction if it can't sign
 */
export async function prepareUpgrade(a: SafeAccount, st: ChainState): Promise<{ pq: PQKey; calls: Call[] }> {
  if (!canUpgrade(a, st)) throw new Error("This wallet can't be upgraded here yet.");
  const chainId = st.chainId;
  const data = proofData(chainId, a, st.nonce);
  const h = keccak256(data);
  const f = await assertChallenge(a.credentialId, h);
  if (!f.prf) throw new Error(NO_PRF);
  const webauthn = encodeWebAuthn(toWebAuthnSig(f.authenticatorData, f.clientDataJSON, f.r, f.s, h));
  const { pq, sig } = await pqSignTied(f.prf, { chainId, x: a.qx, y: a.qy, hash: h }).finally(() => f.prf!.fill(0));
  const both = pqSignerAddress(a.qx, a.qy, pq);
  const proof = encodeSignatures([{ signer: both, data: encodeBoth(webauthn, sig), kind: "contract" }]);
  const i = st.owners.findIndex(o => eq(o, a.burnerSigner));
  return {
    pq,
    calls: [
      selfCall(a.address, encodeFunctionData({ abi: abi.safe, functionName: "swapOwner", args: [i === 0 ? SENTINEL : st.owners[i - 1], a.burnerSigner, both] })),
      selfCall(a.address, encodeFunctionData({ abi: abi.safeTxData, functionName: "checkNSignatures", args: [h, data, proof, 1n] })),
    ],
  };
}

