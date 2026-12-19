import { type Hex, encodeAbiParameters, encodeFunctionData, keccak256, parseAbi } from "viem";
import { publicClient } from "../../chains";
import { assertChallenge } from "../../passkey";
import { NO_PRF, isPQ } from "../../pq";
import { type Call, SENTINEL, abi, encodeSignatures, encodeWebAuthn, selfCall } from "../core";
import { toWebAuthnSig } from "../sign";
import { type ChainState, type SafeAccount, hasPasskey, onChain } from "../state";
import { pqSignTied } from "./client";
import { type PQKey, LATEST, encodeBoth, onVer, pqSignerAddress, sameKey, verOf } from "./lean";

/**
 * EXPERIMENTAL, UNAUDITED: upgrading a wallet to a post-quantum signer (docs/PQ.md). The wallet stays: same address,
 * same money. On one network its owner, the passkey's signer, is swapped for the both-keys signer (BothSigner): the
 * same passkey AND a leanSPHINCS key made from the passkey's secret. Other networks keep the passkey's signer.
 *
 * It can't lock the wallet: the same transaction that swaps the owner asks the wallet to check a signature by the
 * new owner (Safe's checkNSignatures). If the new signer can't sign, the whole transaction fails and nothing changes.
 *
 * Staying up to date: ethereum/lean-sphincs is under audit and puts out new builds of its verifier. A wallet on an
 * older one moves the same way, one more owner swap: the both-keys signer that names the old verifier is swapped
 * for one that names the newest (the same two keys), checked in the same transaction.
 */

/** Where the upgrade is offered: Ethereum only (Austin, 12-09). */
export const UPGRADE_CHAINS = [1];
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The wallet's shape the upgrade is built for: one signature is enough, `owner` is among the signers, no daily
 * limit. Other signers may be there too (Austin, 12-10: "it makes sense to still let them migrate. It just means
 * the post quantum status is yellow"): they stay as they are, see partly(). Not yet: a daily limit (small sends go
 * by the passkey alone, past the new key) and a wallet that needs two signatures. */
const fits = (st: ChainState, owner: string) => st.threshold === 1 && st.owners.some(o => eq(o, owner)) && !st.roles;
/** This wallet can be upgraded on st's network now. A wallet that never sent there too: the same transaction sets
 * it up there first, as a first send does (most wallets have never sent on Ethereum). */
export const canUpgrade = (a: SafeAccount, st: ChainState | undefined): boolean =>
  isPQ() && !!st && UPGRADE_CHAINS.includes(st.chainId) && hasPasskey(a) && !a.watch && !st.pq && fits(st, a.burnerSigner);
/** Upgraded here: this passkey's both-keys signer is a signer. */
export const upgraded = (st: ChainState | undefined) => !!st?.pq;
/** Upgraded here, but another signer can still sign alone with a key that is not post-quantum: yellow, not green.
 * A post-quantum wedgie as the other signer is post-quantum too (state.ts pqWedgies): green. Allowances on: yellow too. */
export const partly = (st: ChainState | undefined) => !!st?.pq && (othersAlone(st) || st.allowances);
/** Another owner signs alone with a key that is not post-quantum. */
export const othersAlone = (st: ChainState) => st.owners.length - 1 > Object.keys(st.pqWedgies).length;
// allowances (repeat.ts): a wallet given one takes it with its own key, a normal one (a TLA-ts model check, 12-19)
/** Upgraded here, on a build of the verifier that isn't the newest. */
export const outdated = (st: ChainState | undefined) => !!st?.pq && verOf(st.pq) < LATEST;
/** This wallet can move to the newest build on st's network now: the same wallets as canUpgrade. */
export const canUpdate = (a: SafeAccount, st: ChainState | undefined): boolean =>
  isPQ() && !!st && outdated(st) && UPGRADE_CHAINS.includes(st.chainId) && hasPasskey(a) && !a.watch && fits(st, onChain(a, st.chainId, st).burnerSigner);

/** Safe 1.3.0 hands an owner a signed message as it is, not tied to the Safe (the wedgie-pq audit, round two, B-1):
 * two 1.3.0 Safes with one both-keys owner would take each other's signed messages. Every Instant Wallet is 1.5.0;
 * this stops a Safe made elsewhere. A wallet not on this network yet is set up as 1.5.0 by the same transaction. */
const VERSION = parseAbi(["function VERSION() view returns (string)"]);
async function newEnough(a: SafeAccount, st: ChainState) {
  if (!st.deployed) return;
  const v = await publicClient(st.chainId).readContract({ address: a.address, abi: VERSION, functionName: "VERSION" });
  const [x, y, z] = v.split(/[.+-]/).map(Number);
  if (!(x > 1 || (x === 1 && (y > 4 || (y === 4 && z >= 1))))) throw new Error(`Post-quantum needs Safe 1.4.1 or newer. This one is ${v}.`);
}

/** What the new owner signs to show it can: any bytes do, these say what they are for. */
const proofData = (chainId: number, a: SafeAccount, nonce: bigint): Hex =>
  encodeAbiParameters([{ type: "string" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }], ["Instant Wallet: post-quantum upgrade", BigInt(chainId), a.address, nonce]);

/**
 * The first Face ID: makes the leanSPHINCS key and the new owner's first signature. Gives the key and the calls
 * for the wallet's own transaction (the second Face ID, by the old owner, through the normal send):
 *   1. swapOwner(the owner now -> the both-keys signer on the newest build)
 *   2. checkNSignatures(the proof, signed by that signer): fails the whole transaction if it can't sign
 * The owner now is the passkey's signer (the upgrade), or the both-keys signer on an older build (the update).
 */
export async function prepareUpgrade(a: SafeAccount, st: ChainState): Promise<{ pq: PQKey; calls: Call[] }> {
  const update = canUpdate(a, st);
  if (!update && !canUpgrade(a, st)) throw new Error("This wallet can't be upgraded here yet.");
  await newEnough(a, st);
  const chainId = st.chainId;
  const from = onChain(a, chainId, st).burnerSigner;
  const data = proofData(chainId, a, st.nonce);
  const h = keccak256(data);
  const f = await assertChallenge(a.credentialId, h);
  if (!f.prf) throw new Error(NO_PRF);
  const webauthn = encodeWebAuthn(toWebAuthnSig(f.authenticatorData, f.clientDataJSON, f.r, f.s, h));
  const made = await pqSignTied(f.prf, { chainId, x: a.qx, y: a.qy, hash: h, v: LATEST }).finally(() => f.prf!.fill(0));
  // an update keeps the key: a passkey that gives another secret here would swap in a key the wallet never had
  if (update && !sameKey(made.pq, st.pq)) throw new Error("This passkey made a different post-quantum key than this wallet's. Nothing was sent.");
  const [pq, sig] = [onVer(made.pq, LATEST), made.sig];
  const both = pqSignerAddress(a.qx, a.qy, pq);
  const proof = encodeSignatures([{ signer: both, data: encodeBoth(webauthn, sig), kind: "contract" }]);
  const i = st.owners.findIndex(o => eq(o, from));
  return {
    pq,
    calls: [
      selfCall(a.address, encodeFunctionData({ abi: abi.safe, functionName: "swapOwner", args: [i === 0 ? SENTINEL : st.owners[i - 1], from, both] })),
      selfCall(a.address, encodeFunctionData({ abi: abi.safeTxData, functionName: "checkNSignatures", args: [h, data, proof, 1n] })),
    ],
  };
}

