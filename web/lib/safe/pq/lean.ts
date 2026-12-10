import { type Address, type Hex, concat, encodeAbiParameters, encodeFunctionData, getContractAddress, keccak256, pad, toHex } from "viem";
import { type Call, deploySignerCall, signerAddress } from "../core";
import { BOTH_CODE, ENSURE_CODE, KEY_CODE, LEAN_CODE_0, LEAN_CODE_1 } from "./codes";

/**
 * EXPERIMENTAL, UNAUDITED: the post-quantum signer of an Instant Wallet (docs/PQ.md). Pure code, no browser APIs, no
 * signer (that is leansphincs.ts and leanKeys.ts).
 *
 * A wallet starts with its passkey's signer as its owner. On a network where it was upgraded (upgrade.ts), that
 * owner is swapped for wedgie-pq's BothSigner: Safe's passkey signer AND a leanSPHINCS key (hashes only,
 * 5,646-byte signatures; github.com/ethereum/lean-sphincs). The contracts are the PQ wedgie's, byte for byte
 * (clawdbotatg/wedgie-pq @ f6c562b): one shared verifier, which is ethereum/lean-sphincs's own, and one small LeanKey
 * per key that names it. When they put out a new build of the verifier, a wallet moves to it with one more owner
 * swap (upgrade.ts): the key is the same, its LeanKey and BothSigner are new ones that name the new verifier. The key comes from the passkey's PRF secret, so one Face ID gives both signatures and every
 * device the passkey syncs to makes the same key.
 *
 * Nothing here needs a factory: the contracts go out through the deterministic deployer that is on every
 * network, at addresses worked out from the keys alone.
 */

/** The leanSPHINCS public key: P (`seed`) and the root, 18 bytes each. `v`: which build of the verifier its contracts
 * name (an index into LEAN_CODES); none is the first, which every key saved before 12-10 is on. */
export type PQKey = { seed: Hex; root: Hex; v?: number };

/** Every build of ethereum/lean-sphincs's verifier a wallet may be on, oldest first (codes.ts). A new one goes at
 * the end: wallets on an older one are offered the move, and keep signing where they are until they take it. */
export const LEAN_CODES: Hex[] = [LEAN_CODE_0, LEAN_CODE_1];
/** The build a new upgrade uses. */
export const LATEST = LEAN_CODES.length - 1;
export const verOf = (pq: Pick<PQKey, "v">): number => pq.v ?? 0;
/** The same key on another build. */
export const onVer = (pq: PQKey, v: number): PQKey => ({ seed: pq.seed, root: pq.root, ...(v ? { v } : {}) });
export const sameKey = (a?: PQKey, b?: PQKey) => a?.seed.toLowerCase() === b?.seed.toLowerCase() && a?.root.toLowerCase() === b?.root.toLowerCase();

/** Arachnid's deterministic deployer: data = salt ‖ creation code. The same address on every network. */
export const DEPLOYER: Address = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const SALT = pad("0x00", { size: 32 });

const isKey = (pq: PQKey) => /^0x[0-9a-fA-F]{36}$/.test(pq.seed) && /^0x[0-9a-fA-F]{36}$/.test(pq.root);
/** A PQKey from anywhere outside (storage, a request): two 18-byte hex strings, or undefined. A key the site made
 * before 12-09 (16-byte halves) is not one. */
export const pqKeyOf = (v: any): PQKey | undefined =>
  v && typeof v.seed === "string" && typeof v.root === "string" && isKey(v) && (v.v === undefined || (Number.isInteger(v.v) && v.v >= 0 && v.v <= LATEST))
    ? onVer({ seed: v.seed.toLowerCase() as Hex, root: v.root.toLowerCase() as Hex }, v.v ?? 0)
    : undefined;

/** A build's verifier: one for every wallet, at the same address on every network. The first is 0xE8Af3366…51c5
 * (wedgie-pq put it on Ethereum and Base), the second 0x141120F5…28cD. */
export const leanVerifier = (v: number): Address => getContractAddress({ opcode: "CREATE2", from: DEPLOYER, salt: SALT, bytecode: LEAN_CODES[v] });
export const LEAN_VERIFIER: Address = leanVerifier(LATEST);
// LeanKey(bytes18 P, bytes18 root, address verifier): a bytes18 sits at the top of its word
const keyInit = (pq: PQKey): Hex =>
  concat([KEY_CODE, encodeAbiParameters([{ type: "bytes18" }, { type: "bytes18" }, { type: "address" }], [pq.seed, pq.root, leanVerifier(verOf(pq))])]);
const bothInit = (passkey: Address, second: Address): Hex => concat([BOTH_CODE, encodeAbiParameters([{ type: "address" }, { type: "address" }], [passkey, second])]);
const at = (init: Hex): Address => getContractAddress({ opcode: "CREATE2", from: DEPLOYER, salt: SALT, bytecode: init });

/** The LeanKey for this leanSPHINCS key. */
export function leanKeyAddress(pq: PQKey): Address {
  if (!isKey(pq)) throw new Error("not a leanSPHINCS key");
  return at(keyInit(pq));
}

/** The wallet's signer on the post-quantum site: both the passkey and the leanSPHINCS key. */
export const pqSignerAddress = (x: Hex | bigint, y: Hex | bigint, pq: PQKey): Address => at(bothInit(signerAddress(x, y), leanKeyAddress(pq)));

/** A passkey's signers: the plain one, and with its leanSPHINCS key the ones that need both, one per build of the
 * verifier. A server that asks "is this passkey this wallet's owner?" takes any: which one it is depends on the
 * network (upgraded there or not, moved to the newest build or not). */
export const signersOf = (x: Hex | bigint, y: Hex | bigint, pq?: PQKey): Address[] => [signerAddress(x, y), ...(pq ? LEAN_CODES.map((_, v) => pqSignerAddress(x, y, onVer(pq, v))) : [])];

/** The helper the two deploys below go through (contracts/pq/Ensure.sol). The same address on every network. */
export const ENSURE: Address = getContractAddress({ opcode: "CREATE2", from: DEPLOYER, salt: SALT, bytecode: ENSURE_CODE });
const ensureAbi = [{ type: "function", name: "ensure", stateMutability: "nonpayable", inputs: [{ name: "init", type: "bytes" }], outputs: [] }] as const;

/** What BothSigner and LeanKey say about themselves: how a wallet's both-keys owner is found on chain with no
 * Face ID (state.ts readChain). */
export const bothAbi = [
  { type: "function", name: "curve", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "slh", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;
export const leanKeyAbi = [
  { type: "function", name: "P", stateMutability: "view", inputs: [], outputs: [{ type: "bytes18" }] },
  { type: "function", name: "root", stateMutability: "view", inputs: [], outputs: [{ type: "bytes18" }] },
] as const;

/** The deploys behind pqSignerAddress, in order: the passkey's signer, the helper, then through the helper the
 * shared verifier, the key's LeanKey and BothSigner.
 * The caller leaves out the ones already there. Through the helper, one that someone else deploys just before this
 * lands is skipped; sent straight to the deployer it burned the whole send. */
export function pqDeployCalls(x: Hex | bigint, y: Hex | bigint, pq: PQKey): { address: Address; call: Call }[] {
  const passkey = signerAddress(x, y);
  const owner = leanKeyAddress(pq);
  const viaDeployer = (init: Hex): Call => ({ to: DEPLOYER, value: 0n, data: concat([SALT, init]) });
  const viaEnsure = (init: Hex): Call => ({ to: ENSURE, value: 0n, data: encodeFunctionData({ abi: ensureAbi, functionName: "ensure", args: [init] }) });
  return [
    { address: passkey, call: deploySignerCall(x, y) },
    { address: ENSURE, call: viaDeployer(ENSURE_CODE) },
    { address: leanVerifier(verOf(pq)), call: viaEnsure(LEAN_CODES[verOf(pq)]) },
    { address: owner, call: viaEnsure(keyInit(pq)) },
    { address: at(bothInit(passkey, owner)), call: viaEnsure(bothInit(passkey, owner)) },
  ];
}

/** keccak256("wedgie-pq BothSigner v1"): BothSigner.DOMAIN. */
export const BOTH_DOMAIN: Hex = keccak256(toHex("wedgie-pq BothSigner v1"));
/** What the leanSPHINCS key signs for `hash` (BothSigner.slhHash: the contract's name for its second key's hash): the hash tied to the network and to the signer
 * contract, so its signature is an approval nowhere else. LeanKey puts four zero bytes after it: the scheme's messages
 * are 36 bytes. The passkey signs `hash` itself. */
export const slhHash = (chainId: number, both: Address, hash: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }], [BOTH_DOMAIN, BigInt(chainId), both, hash]));

/** What BothSigner reads: abi.encode(bytes passkeySignature, bytes leanSignature). */
export const encodeBoth = (webauthn: Hex, slh: Hex): Hex => encodeAbiParameters([{ type: "bytes" }, { type: "bytes" }], [webauthn, slh]);
