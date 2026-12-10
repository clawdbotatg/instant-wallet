import { type Address, type Hex, bytesToHex } from "viem";
import { assertChallenge } from "../passkey";
import { bytesToBase64url, hexToBytes } from "../webauthn";
import { NO_PRF } from "../pq";
import { type Sig, type WebAuthnSig, encodeWebAuthn } from "./core";
import { pqSign } from "./pq/client";
import { LEAN_CODES, encodeBoth, onVer, pqSignerAddress, sameKey, slhHash } from "./pq/lean";
import { knownAccounts } from "./state";

/**
 * A passkey signature in the shape Safe's passkey signer checks: it rebuilds clientDataJSON as
 * `{"type":"webauthn.get","challenge":"<b64url(hash)>",` + clientDataFields + `}` and verifies P-256 over
 * sha256(authenticatorData ‖ sha256(clientDataJSON)). So we send everything after the challenge as the fields.
 */
export function toWebAuthnSig(authenticatorData: Uint8Array, clientDataJSON: Uint8Array, r: Hex, s: Hex, challenge: Hex): WebAuthnSig {
  const json = new TextDecoder().decode(clientDataJSON);
  const prefix = `{"type":"webauthn.get","challenge":"${bytesToBase64url(hexToBytes(challenge))}",`;
  if (!json.startsWith(prefix) || !json.endsWith("}")) throw new Error("This browser's passkey format isn't supported yet.");
  return { authenticatorData: bytesToHex(authenticatorData), clientDataFields: json.slice(prefix.length, -1), r: BigInt(r), s: BigInt(s) };
}

/**
 * One Face ID over `hash`, as the bytes `signer` reads. Where the wallet was upgraded, `signer` is the both-keys
 * signer and needs two signatures (BothSigner, docs/PQ.md): the passkey's over `hash`, and the leanSPHINCS one, made
 * from the PRF secret the same Face ID gave, over `hash` tied to the network and to `signer` (slhHash).
 */
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function signerBytes(credentialId: string, signer: Address, hash: Hex, chainId: number): Promise<Hex> {
  const a = await assertChallenge(credentialId, hash);
  const webauthn = encodeWebAuthn(toWebAuthnSig(a.authenticatorData, a.clientDataJSON, a.r, a.s, hash));
  // the both-keys signer of this passkey (a network where the wallet was upgraded)? Then the second signature too
  // on any build of the verifier: the saved key may still name the build before a move the chain already shows
  const k = knownAccounts().find(k => k.credentialId === credentialId && !!k.pq && LEAN_CODES.some((_, v) => eq(pqSignerAddress(k.qx, k.qy, onVer(k.pq!, v)), signer)));
  if (!k?.pq) {
    a.prf?.fill(0);
    return webauthn;
  }
  if (!a.prf) throw new Error(NO_PRF);
  const made = await pqSign(a.prf, slhHash(chainId, signer, hash)).finally(() => a.prf!.fill(0));
  // the key this Face ID made must be the wallet's: a passkey that gives another secret on this device would sign
  // with a key the wallet doesn't know (review 12-04, finding 7)
  if (!sameKey(k.pq, made.pq))
    throw new Error("This passkey made a different post-quantum key than this wallet's. Nothing was sent.");
  return encodeBoth(webauthn, made.sig);
}

/** Face ID over `hash`; returns the Safe contract signature for `signer` (the burner's signer contract). */
export async function passkeySign(credentialId: string, signer: Address, hash: Hex, chainId: number): Promise<Sig> {
  return { signer, data: await signerBytes(credentialId, signer, hash, chainId), kind: "contract" };
}

/** The raw signature bytes (for Roles' signed calls, which take the signer's bytes directly). */
export const passkeySignRaw = (credentialId: string, signer: Address, hash: Hex, chainId: number): Promise<Hex> => signerBytes(credentialId, signer, hash, chainId);
