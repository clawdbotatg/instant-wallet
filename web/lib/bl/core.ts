import {
  type Address,
  type Hex,
  type SignableMessage,
  type TypedDataDefinition,
  concat,
  domainSeparator,
  encodeAbiParameters,
  encodePacked,
  encodeFunctionData,
  getContractAddress,
  hashStruct,
  hashTypedData,
  keccak256,
  numberToHex,
  parseAbi,
  size,
  stringToHex,
  zeroAddress,
} from "viem";
import { MULTICALL3 } from "../safe/config";
import { hashMessage as hash7739Message, hashTypedData as hash7739TypedData } from "viem/experimental/erc7739";

/**
 * A Bootloader wallet (github.com/leekt/Bootloader, github.com/clawdbotatg/bootloader-lab): pure plumbing, no RPC.
 *
 * The address comes from the passkey alone: their factory makes an ERC-1967 proxy whose CREATE2 salt is the
 * ordered signer list. It starts on Bootloader, which can only change keys or hand off. The first send hands
 * it to InstantAccount (one Face ID), then every send is one Face ID over an EIP-712 `Execute`.
 *
 * Every address here is CREATE2 through 0x4e59…956C with salt 0, so it is the same on every network where
 * it has been deployed (scripts in bootloader-lab).
 */

export const BL = {
  factory: "0xa6E9c41Adab5F66d7EFfE5104596468C2f910429",
  bootloader: "0xE08E5AE04dBce62E444340309f97F66D106A8EC9",
  instantAccount: "0x8261475984Cd96680F8e0F5C85CFDbE6523c2E4c",
  webauthnVerifier: "0x9794E91CDAa40E4470E8f249CD88c9E3A5F4c2f4",
} as const satisfies Record<string, Address>;

/** keccak256(ERC1967Proxy creation code ‖ abi.encode(bootloader, "")): the same for every wallet. */
const PROXY_INIT_HASH: Hex = "0xb5e34891df1d080474251adb359663093f07793eba029c521d27748527be4422";

export const BATCH_OPDATA_MODE: Hex = "0x0100000000007821000100000000000000000000000000000000000000000000";

export type Signer = { verifier: Address; key: Hex };
export type Call = { to: Address; value: bigint; data: Hex };

export const blAbi = parseAbi([
  "struct Signer { address verifier; bytes key; }",
  "struct Call { address target; uint256 value; bytes data; }",
  "function getAddress(Signer[] initial, uint256 nonce) view returns (address)",
  "function create(Signer[] initial, uint256 nonce) returns (address)",
  "function createAndMigrateWithSig(Signer[] initial, uint256 nonce, bytes[] updates, bytes signatures) returns (address)",
  "function migrate(address implementation, bytes initData)",
  "function activate()",
  "function execute(bytes32 mode, bytes executionData) payable",
  "function nonce() view returns (uint256)",
  "function updateNonce() view returns (uint256)",
  "function signers() view returns (Signer[])",
  "function signerHash() view returns (bytes32)",
  "function implementation() view returns (address)",
  "function executeHash(address route, bytes[] updates, Call[] calls, uint256 nonce, uint256 deadline) view returns (bytes32)",
  "function keyProofHash(bytes32 nextSigners, uint256 index) view returns (bytes32)",
  "function updateSigners(Signer[] next, bytes[] proofs)",
  "function updateImplementation(address next, bytes initData)",
  "function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)",
]);

const signerTuple = {
  type: "tuple[]",
  components: [
    { name: "verifier", type: "address" },
    { name: "key", type: "bytes" },
  ],
} as const;

const callTuple = {
  type: "tuple[]",
  components: [
    { name: "target", type: "address" },
    { name: "value", type: "uint256" },
    { name: "data", type: "bytes" },
  ],
} as const;

// ---------------------------------------------------------------- the address

/** The passkey as a Bootloader signer: OpenZeppelin's WebAuthn verifier, key = qx ‖ qy. */
export const passkeySigner = (qx: Hex, qy: Hex): Signer => ({ verifier: BL.webauthnVerifier, key: concat([qx, qy]) });

export const signersHash = (list: Signer[]): Hex => keccak256(encodeAbiParameters([signerTuple], [list]));

/** The wallet's address on every network: CREATE2(factory, keccak256(abi.encode(signers, nonce)), proxy). */
export function blAddress(initial: Signer[], nonce = 0n): Address {
  const salt = keccak256(encodeAbiParameters([signerTuple, { type: "uint256" }], [initial, nonce]));
  return getContractAddress({ opcode: "CREATE2", from: BL.factory, salt, bytecodeHash: PROXY_INIT_HASH });
}

// ---------------------------------------------------------------- signatures

/** One big-endian uint16 length and the raw proof per signer, in signer order. */
export const frame = (proofs: Hex[]): Hex =>
  concat(proofs.flatMap(p => [numberToHex(size(p), { size: 2 }), p]));

// ---------------------------------------------------------------- first use: Bootloader -> InstantAccount

/** The one update the first send carries: hand the proxy to InstantAccount. */
export const installUpdates = (): Hex[] => [
  encodeFunctionData({
    abi: blAbi,
    functionName: "migrate",
    args: [BL.instantAccount, encodeFunctionData({ abi: blAbi, functionName: "activate" })],
  }),
];

/** What the passkey signs to install: Bootloader's EIP-712 Execute, bound to the relay that submits it. */
export function installHash(chainId: number, account: Address, initial: Signer[], route: Address): Hex {
  const state = keccak256(
    encodeAbiParameters([{ type: "address" }, { type: "uint256" }, signerTuple], [BL.bootloader, 0n, initial]),
  );
  const [update] = installUpdates();
  return hashTypedData({
    domain: { name: "Bootloader", version: "1", chainId, verifyingContract: account },
    types: {
      Execute: [
        { name: "state", type: "bytes32" },
        { name: "route", type: "address" },
        { name: "calls", type: "bytes[]" },
      ],
    },
    primaryType: "Execute",
    message: { state, route, calls: [update] },
  });
}

/** The relay's call: deploy the proxy and install InstantAccount in one transaction. */
export const installData = (initial: Signer[], signatures: Hex, nonce = 0n): Hex =>
  encodeFunctionData({
    abi: blAbi,
    functionName: "createAndMigrateWithSig",
    args: [initial, nonce, installUpdates(), signatures],
  });

/**
 * The install always names Multicall3 as its route, and always goes through it: then one signature works both
 * when the proxy doesn't exist yet (the factory passes Multicall3, its caller, as the route) and when someone
 * else already deployed the bare proxy (anyone can: then Bootloader.execute, called by Multicall3).
 */
export const INSTALL_ROUTE: Address = MULTICALL3;

/** Install on a proxy someone already deployed (still on Bootloader). Called from Multicall3. */
export const installOnProxy = (signatures: Hex): Hex =>
  encodeFunctionData({
    abi: blAbi,
    functionName: "execute",
    args: [
      BATCH_OPDATA_MODE,
      encodeAbiParameters(
        [callTuple, { type: "bytes" }],
        [[], encodeAbiParameters([{ type: "address" }, { type: "bytes[]" }, { type: "bytes" }], [INSTALL_ROUTE, installUpdates(), signatures])],
      ),
    ],
  });

/** The install as one Multicall3 call: deploy-and-install, or install on the bare proxy. */
export const installCall = (account: Address, initial: Signer[], signatures: Hex, proxyThere: boolean) =>
  proxyThere ? { target: account, allowFailure: false, callData: installOnProxy(signatures) } : { target: BL.factory as Address, allowFailure: false, callData: installData(initial, signatures) };

// ---------------------------------------------------------------- sends

export type Exec = { calls: Call[]; updates?: Hex[]; route?: Address; nonce: bigint; deadline: bigint };

const accountDomain = (chainId: number, account: Address) =>
  ({ name: "InstantAccount", version: "1", chainId, verifyingContract: account }) as const;

/** What every signer signs for a send. `signers` is the wallet's current signerHash. */
export function executeHash(chainId: number, account: Address, signers: Hex, e: Exec): Hex {
  return hashTypedData({
    domain: accountDomain(chainId, account),
    types: {
      Execute: [
        { name: "signers", type: "bytes32" },
        { name: "route", type: "address" },
        { name: "updates", type: "bytes[]" },
        { name: "calls", type: "Call[]" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
      Call: [
        { name: "target", type: "address" },
        { name: "value", type: "uint256" },
        { name: "data", type: "bytes" },
      ],
    },
    primaryType: "Execute",
    message: {
      signers,
      route: e.route ?? zeroAddress,
      updates: e.updates ?? [],
      calls: e.calls.map(c => ({ target: c.to, value: c.value, data: c.data })),
      nonce: e.nonce,
      deadline: e.deadline,
    },
  });
}

/** The relay's call into the wallet: execute(BATCH_OPDATA_MODE, abi.encode(calls, abi.encode(route, updates, auth))). */
export function executeData(e: Exec, signatures: Hex): Hex {
  const auth = concat([numberToHex(e.nonce, { size: 32 }), numberToHex(e.deadline, { size: 32 }), signatures]);
  const opData = encodeAbiParameters(
    [{ type: "address" }, { type: "bytes[]" }, { type: "bytes" }],
    [e.route ?? zeroAddress, e.updates ?? [], auth],
  );
  const executionData = encodeAbiParameters(
    [callTuple, { type: "bytes" }],
    [e.calls.map(c => ({ target: c.to, value: c.value, data: c.data })), opData],
  );
  return encodeFunctionData({ abi: blAbi, functionName: "execute", args: [BATCH_OPDATA_MODE, executionData] });
}

// ---------------------------------------------------------------- sign-in and typed data (ERC-1271 via ERC-7739)

/** What the passkey signs for a site's personal_sign. The signature is the framed bundle, unwrapped. */
export const messageHash = (chainId: number, account: Address, message: SignableMessage): Hex =>
  hash7739Message({ message, verifierDomain: accountDomain(chainId, account) });

/** What the passkey signs for a site's eth_signTypedData_v4: the site's own typed data, nested. */
export const typedHash = (chainId: number, account: Address, typed: TypedDataDefinition): Hex =>
  hash7739TypedData({
    ...(typed as any),
    verifierDomain: { ...accountDomain(chainId, account), salt: "0x0000000000000000000000000000000000000000000000000000000000000000" },
  });

type Fields = readonly { name: string; type: string }[];

/** Every struct type `primary` uses, itself included, sorted by name: how EIP-712 lists them after TypedDataSign. */
function contentsType(primary: string, types: Record<string, Fields>): string {
  const found = new Set<string>();
  const walk = (t: string) => {
    if (found.has(t) || !types[t]) return;
    found.add(t);
    for (const f of types[t]) walk(f.type.replace(/\[\d*\]/g, ""));
  };
  walk(primary);
  return [...found]
    .sort()
    .map(t => `${t}(${types[t].map(f => `${f.type} ${f.name}`).join(",")})`)
    .join("");
}

/**
 * The signature a site gets back for typed data (ERC-7739): the framed bundle, the site's domain separator, the
 * contents hash, and the contents type in explicit mode (`types ‖ name`).
 *
 * Not viem's wrapTypedDataSignature: it sends the contents type in implicit mode, which only matches the hash
 * when the primary type sorts first by name. Permit2's PermitSingle (after PermitDetails) fails that way.
 */
export function typedSignature(typed: TypedDataDefinition, signatures: Hex): Hex {
  const { domain, types, primaryType, message } = typed as any;
  const { EIP712Domain: _, ...structs } = types as Record<string, Fields>;
  const descr = stringToHex(contentsType(primaryType, structs) + primaryType);
  return encodePacked(
    ["bytes", "bytes32", "bytes32", "bytes", "uint16"],
    [
      signatures,
      domainSeparator({ domain: domain ?? {} }),
      hashStruct({ data: message, types: structs as any, primaryType }),
      descr,
      size(descr),
    ],
  );
}
