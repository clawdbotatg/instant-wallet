import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import { type Address, type Hex, concat, encodeAbiParameters, getContractAddress, pad, toHex } from "viem";
import { type Call, deploySignerCall, signerAddress } from "../core";
import { BOTH_CODE, SLH_CODE } from "./codes";

/**
 * EXPERIMENTAL, UNAUDITED: the post-quantum Instant Wallet (docs/PQ.md). Pure code, no browser APIs.
 *
 * The wallet's signer is BothSigner: Safe's passkey signer AND an SLH-DSA key (FIPS 205, SHA2-128s: hashes only,
 * 7,856-byte signatures), checked on chain by wedgie-pq's SlhSigner. The SLH-DSA key comes from the passkey's PRF
 * secret, so one Face ID gives both signatures and every device the passkey syncs to makes the same key.
 *
 * Nothing here needs a factory: the three contracts go out through the deterministic deployer that is on every
 * network, at addresses worked out from the keys alone.
 */

/** The SLH-DSA public key: PK.seed and PK.root, 16 bytes each. */
export type PQKey = { seed: Hex; root: Hex };

/** Arachnid's deterministic deployer: data = salt ‖ creation code. The same address on every network. */
export const DEPLOYER: Address = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const SALT = pad("0x00", { size: 32 });
const INFO = new TextEncoder().encode("instant-wallet pq slh-dsa-sha2-128s v1");

/** The passkey's PRF secret → the SLH-DSA key pair. The secret key holds SK.seed, SK.prf, PK.seed, PK.root. */
export function slhKeys(prf: Uint8Array): { secretKey: Uint8Array; pq: PQKey } {
  if (prf.length !== 32) throw new Error("the passkey's secret must be 32 bytes");
  const seed = hkdf(sha256, prf, undefined, INFO, 48);
  const k = slh_dsa_sha2_128s.keygen(seed);
  seed.fill(0);
  return { secretKey: k.secretKey, pq: { seed: toHex(k.publicKey.slice(0, 16)), root: toHex(k.publicKey.slice(16, 32)) } };
}

/** The SLH-DSA signature of a 32-byte hash: the plain form, no context, as SlhSigner checks it. */
export function slhSign(secretKey: Uint8Array, hash: Uint8Array): Uint8Array {
  if (hash.length !== 32) throw new Error("hash must be 32 bytes");
  return slh_dsa_sha2_128s.sign(hash, secretKey);
}

const isKey = (pq: PQKey) => /^0x[0-9a-fA-F]{32}$/.test(pq.seed) && /^0x[0-9a-fA-F]{32}$/.test(pq.root);
/** A PQKey from anywhere outside (storage, a request): two 16-byte hex strings, or undefined. */
export const pqKeyOf = (v: any): PQKey | undefined => (v && typeof v.seed === "string" && typeof v.root === "string" && isKey(v) ? { seed: v.seed.toLowerCase() as Hex, root: v.root.toLowerCase() as Hex } : undefined);

const slhInit = (pq: PQKey): Hex => concat([SLH_CODE, encodeAbiParameters([{ type: "bytes16" }, { type: "bytes16" }, { type: "bool" }], [pq.seed, pq.root, false])]);
const bothInit = (passkey: Address, slh: Address): Hex => concat([BOTH_CODE, encodeAbiParameters([{ type: "address" }, { type: "address" }], [passkey, slh])]);
const at = (init: Hex): Address => getContractAddress({ opcode: "CREATE2", from: DEPLOYER, salt: SALT, bytecode: init });

/** The SlhSigner for this SLH-DSA key. */
export function slhAddress(pq: PQKey): Address {
  if (!isKey(pq)) throw new Error("not an SLH-DSA key");
  return at(slhInit(pq));
}

/** The wallet's signer on the post-quantum site: both the passkey and the SLH-DSA key. */
export const pqSignerAddress = (x: Hex | bigint, y: Hex | bigint, pq: PQKey): Address => at(bothInit(signerAddress(x, y), slhAddress(pq)));

/** A passkey's signer: the plain one, or with an SLH-DSA key the one that needs both. Every place that names a
 * passkey's signer goes through this. */
export const ownerOf = (x: Hex | bigint, y: Hex | bigint, pq?: PQKey): Address => (pq ? pqSignerAddress(x, y, pq) : signerAddress(x, y));

/** The three deploys behind pqSignerAddress, in order. The caller leaves out the ones already there. */
export function pqDeployCalls(x: Hex | bigint, y: Hex | bigint, pq: PQKey): { address: Address; call: Call }[] {
  const passkey = signerAddress(x, y);
  const slh = slhAddress(pq);
  const viaDeployer = (init: Hex): Call => ({ to: DEPLOYER, value: 0n, data: concat([SALT, init]) });
  return [
    { address: passkey, call: deploySignerCall(x, y) },
    { address: slh, call: viaDeployer(slhInit(pq)) },
    { address: at(bothInit(passkey, slh)), call: viaDeployer(bothInit(passkey, slh)) },
  ];
}

/** What BothSigner reads: abi.encode(bytes passkeySignature, bytes slhSignature). */
export const encodeBoth = (webauthn: Hex, slh: Hex): Hex => encodeAbiParameters([{ type: "bytes" }, { type: "bytes" }], [webauthn, slh]);
