import { type Address, type Hex, concat, encodeAbiParameters, encodeFunctionData, getContractAddress, keccak256, pad, toHex } from "viem";
import { isPQ } from "../../pq";
import { type Call, deploySignerCall, signerAddress } from "../core";
import { BOTH_CODE, C13_CODE, ENSURE_CODE, OWNER_CODE } from "./codes";

/**
 * EXPERIMENTAL, UNAUDITED: the post-quantum Instant Wallet (docs/PQ.md). Pure code, no browser APIs, no signer
 * (that is c13wasm.ts).
 *
 * The wallet's signer is wedgie-pq's BothSigner: Safe's passkey signer AND a SPHINCS- C13 key (hashes only,
 * 3,688-byte signatures). The C13 key is checked on chain by nconsigny/SPHINCS-'s own contracts, byte for byte:
 * one shared verifier, and one small SphincsOwnerAccount per key that names it. The key comes from the passkey's
 * PRF secret, so one Face ID gives both signatures and every device the passkey syncs to makes the same key.
 *
 * Nothing here needs a factory: the contracts go out through the deterministic deployer that is on every
 * network, at addresses worked out from the keys alone.
 */

/** The C13 public key: pkSeed and pkRoot, 16 bytes each. */
export type PQKey = { seed: Hex; root: Hex };

/** Arachnid's deterministic deployer: data = salt ‖ creation code. The same address on every network. */
export const DEPLOYER: Address = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const SALT = pad("0x00", { size: 32 });

const isKey = (pq: PQKey) => /^0x[0-9a-fA-F]{32}$/.test(pq.seed) && /^0x[0-9a-fA-F]{32}$/.test(pq.root);
/** A PQKey from anywhere outside (storage, a request): two 16-byte hex strings, or undefined. */
export const pqKeyOf = (v: any): PQKey | undefined => (v && typeof v.seed === "string" && typeof v.root === "string" && isKey(v) ? { seed: v.seed.toLowerCase() as Hex, root: v.root.toLowerCase() as Hex } : undefined);

/** The one C13 verifier: the same address on every network, the same code as SPHINCS-'s own on Sepolia. */
export const C13_VERIFIER: Address = getContractAddress({ opcode: "CREATE2", from: DEPLOYER, salt: SALT, bytecode: C13_CODE });
const NO_FRAMES: Address = "0x0000000000000000000000000000000000000000"; // the owner account can never send, only answer
// SphincsOwnerAccount(bytes32 pkSeed, bytes32 pkRoot, address verifier, address frameModule): the key sits in the top half of each word
const ownerInit = (pq: PQKey): Hex =>
  concat([OWNER_CODE, encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "address" }, { type: "address" }], [pad(pq.seed, { size: 32, dir: "right" }), pad(pq.root, { size: 32, dir: "right" }), C13_VERIFIER, NO_FRAMES])]);
const bothInit = (passkey: Address, second: Address): Hex => concat([BOTH_CODE, encodeAbiParameters([{ type: "address" }, { type: "address" }], [passkey, second])]);
const at = (init: Hex): Address => getContractAddress({ opcode: "CREATE2", from: DEPLOYER, salt: SALT, bytecode: init });

/** The SphincsOwnerAccount for this C13 key. */
export function c13Address(pq: PQKey): Address {
  if (!isKey(pq)) throw new Error("not a SPHINCS- key");
  return at(ownerInit(pq));
}

/** The wallet's signer on the post-quantum site: both the passkey and the C13 key. */
export const pqSignerAddress = (x: Hex | bigint, y: Hex | bigint, pq: PQKey): Address => at(bothInit(signerAddress(x, y), c13Address(pq)));

/** One way to say it everywhere. */
export const NO_PQ_KEY = "This wallet's post-quantum key is missing. Sign in again.";

/** A passkey's signer: the plain one, or with a C13 key the one that needs both. Every place that names a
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

/** The deploys behind pqSignerAddress, in order: the passkey's signer, the helper, then through the helper the
 * shared verifier, the key's owner account (it refuses to be made before the verifier is there) and BothSigner.
 * The caller leaves out the ones already there. Through the helper, one that someone else deploys just before this
 * lands is skipped; sent straight to the deployer it burned the whole send. */
export function pqDeployCalls(x: Hex | bigint, y: Hex | bigint, pq: PQKey): { address: Address; call: Call }[] {
  const passkey = signerAddress(x, y);
  const owner = c13Address(pq);
  const viaDeployer = (init: Hex): Call => ({ to: DEPLOYER, value: 0n, data: concat([SALT, init]) });
  const viaEnsure = (init: Hex): Call => ({ to: ENSURE, value: 0n, data: encodeFunctionData({ abi: ensureAbi, functionName: "ensure", args: [init] }) });
  return [
    { address: passkey, call: deploySignerCall(x, y) },
    { address: ENSURE, call: viaDeployer(ENSURE_CODE) },
    { address: C13_VERIFIER, call: viaEnsure(C13_CODE) },
    { address: owner, call: viaEnsure(ownerInit(pq)) },
    { address: at(bothInit(passkey, owner)), call: viaEnsure(bothInit(passkey, owner)) },
  ];
}

/** keccak256("wedgie-pq BothSigner v1"): BothSigner.DOMAIN. */
export const BOTH_DOMAIN: Hex = keccak256(toHex("wedgie-pq BothSigner v1"));
/** What the C13 key signs for `hash` (BothSigner.slhHash: the contract's name for its second key's hash): the hash tied to the network and to the signer
 * contract, so its signature is an approval nowhere else. The passkey signs `hash` itself. */
export const slhHash = (chainId: number, both: Address, hash: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }], [BOTH_DOMAIN, BigInt(chainId), both, hash]));

/** What BothSigner reads: abi.encode(bytes passkeySignature, bytes c13Signature). */
export const encodeBoth = (webauthn: Hex, slh: Hex): Hex => encodeAbiParameters([{ type: "bytes" }, { type: "bytes" }], [webauthn, slh]);
