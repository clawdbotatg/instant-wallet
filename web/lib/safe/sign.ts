import { type Address, type Hex, bytesToHex } from "viem";
import { assertChallenge } from "../passkey";
import { bytesToBase64url, hexToBytes } from "../webauthn";
import { NO_PRF, isPQ } from "../pq";
import { type Sig, type WebAuthnSig, encodeWebAuthn } from "./core";
import { pqSign } from "./pq/client";
import { encodeBoth } from "./pq/slh";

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
 * One Face ID over `hash`, as the bytes the passkey's signer contract reads. On the post-quantum site that signer
 * needs two signatures (BothSigner, docs/PQ.md): the passkey's, and the SLH-DSA one made from the PRF secret the
 * same Face ID gave.
 */
async function signerBytes(credentialId: string, hash: Hex): Promise<Hex> {
  const a = await assertChallenge(credentialId, hash);
  const webauthn = encodeWebAuthn(toWebAuthnSig(a.authenticatorData, a.clientDataJSON, a.r, a.s, hash));
  if (!isPQ()) return webauthn;
  if (!a.prf) throw new Error(NO_PRF);
  return encodeBoth(webauthn, (await pqSign(a.prf, hash)).sig);
}

/** Face ID over `hash`; returns the Safe contract signature for `signer` (the burner's signer contract). */
export async function passkeySign(credentialId: string, signer: Address, hash: Hex): Promise<Sig> {
  return { signer, data: await signerBytes(credentialId, hash), kind: "contract" };
}

/** The raw signature bytes (for Roles' signed calls, which take the signer's bytes directly). */
export const passkeySignRaw = (credentialId: string, hash: Hex): Promise<Hex> => signerBytes(credentialId, hash);
