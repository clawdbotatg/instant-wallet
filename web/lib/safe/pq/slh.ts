import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import { type Address, type Hex, concat, encodeAbiParameters, encodeFunctionData, getContractAddress, keccak256, pad, toHex } from "viem";
import { isPQ } from "../../pq";
import { type Call, deploySignerCall, signerAddress } from "../core";
import { BOTH_CODE, ENSURE_CODE, SLH_CODE } from "./codes";

/**
 * EXPERIMENTAL, UNAUDITED: the post-quantum Instant Wallet (docs/PQ.md). Pure code, no browser APIs.
 *
 * The wallet's signer is wedgie-pq's BothSigner (the PQ wedgie's own): Safe's passkey signer AND an SLH-DSA key (FIPS 205, SHA2-128s: hashes only,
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
  const sig = slh_dsa_sha2_128s.sign(hash, secretKey);
  // checked here, before it leaves: a signature that came out wrong must never be seen (review 12-04, finding 7)
  if (!slh_dsa_sha2_128s.verify(sig, hash, secretKey.slice(32, 64))) throw new Error("The post-quantum signature came out wrong. Nothing was sent.");
  return sig;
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

/** One way to say it everywhere. */
export const NO_PQ_KEY = "This wallet's post-quantum key is missing. Sign in again.";

/** A passkey's signer: the plain one, or with an SLH-DSA key the one that needs both. Every place that names a
 * passkey's signer goes through this. On the post-quantum site a missing key is an error, never the plain signer:
 * that would be a wallet at another address that the passkey alone can spend (review 12-04, finding 6). */
export function ownerOf(x: Hex | bigint, y: Hex | bigint, pq?: PQKey): Address {
  if (pq) return pqSignerAddress(x, y, pq);
  if (isPQ()) throw new Error(NO_PQ_KEY);
  return signerAddress(x, y);
}

/** The helper the two deploys below go through (contracts/pq/Ensure.sol). The same address on every network. */
export const ENSURE: Address = getContractAddress({ opcode: "CREATE2", from: DEPLOYER, salt: SALT, bytecode: ENSURE_CODE });
const ensureAbi = [{ type: "function", name: "ensure", stateMutability: "nonpayable", inputs: [{ name: "init", type: "bytes" }], outputs: [] }] as const;

/** The deploys behind pqSignerAddress, in order: the passkey's signer, the helper, then the SLH-DSA signer and
 * BothSigner through the helper. The caller leaves out the ones already there. Through the helper, one that someone
 * else deploys just before this lands is skipped; sent straight to the deployer it burned the whole send. */
export function pqDeployCalls(x: Hex | bigint, y: Hex | bigint, pq: PQKey): { address: Address; call: Call }[] {
  const passkey = signerAddress(x, y);
  const slh = slhAddress(pq);
  const viaDeployer = (init: Hex): Call => ({ to: DEPLOYER, value: 0n, data: concat([SALT, init]) });
  const viaEnsure = (init: Hex): Call => ({ to: ENSURE, value: 0n, data: encodeFunctionData({ abi: ensureAbi, functionName: "ensure", args: [init] }) });
  return [
    { address: passkey, call: deploySignerCall(x, y) },
    { address: ENSURE, call: viaDeployer(ENSURE_CODE) },
    { address: slh, call: viaEnsure(slhInit(pq)) },
    { address: at(bothInit(passkey, slh)), call: viaEnsure(bothInit(passkey, slh)) },
  ];
}

/** keccak256("wedgie-pq BothSigner v1"): BothSigner.DOMAIN. */
export const BOTH_DOMAIN: Hex = keccak256(toHex("wedgie-pq BothSigner v1"));
/** What the SLH-DSA key signs for `hash` (BothSigner.slhHash): the hash tied to the network and to the signer
 * contract, so its signature is an approval nowhere else. The passkey signs `hash` itself. */
export const slhHash = (chainId: number, both: Address, hash: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }], [BOTH_DOMAIN, BigInt(chainId), both, hash]));

/** What BothSigner reads: abi.encode(bytes passkeySignature, bytes slhSignature). */
export const encodeBoth = (webauthn: Hex, slh: Hex): Hex => encodeAbiParameters([{ type: "bytes" }, { type: "bytes" }], [webauthn, slh]);
