import { type Address, type Hex, encodeFunctionData, hashTypedData, keccak256, toHex, zeroAddress } from "viem";
import { type Call, type SafeTx, abi, batch } from "./core";

/**
 * CoW Protocol (docs/SWAP.md): a swap with no relay and no gas coin. The wallet signs an order off chain (ERC-1271,
 * checked by the Safe's fallback handler); a solver fills it and takes its cost out of the coin being sold. The
 * approval is a signed Safe transaction, for exactly what is sold, that the solver runs just before (the order's
 * pre-hook): nothing stays approved. Proven live on Base 12-01 (tools/cow-live.mts): a Safe with 0 ETH sold WETH.
 * Only a coin can be sold this way (the network's own coin needs a transaction of ours first), on one network.
 */
export const COW_SETTLEMENT: Address = "0x9008D19f58AAbD9eD0D60971565AA8510560ab41";
export const COW_VAULT_RELAYER: Address = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110";
/** How CoW names the network's own coin as what you get. */
export const COW_NATIVE: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
/** api.cow.fi/<name>: each answered /version on 12-01. */
export const COW_API: Record<number, string> = { 1: "mainnet", 100: "xdai", 8453: "base", 42161: "arbitrum_one", 137: "polygon", 43114: "avalanche", 56: "bnb" };
export const cowUrl = (chainId: number) => (COW_API[chainId] ? `https://api.cow.fi/${COW_API[chainId]}/api/v1` : null);
/** Gas the solver may spend on the approval: a Safe tx signed by a passkey (~200k, more where P-256 runs in Solidity). */
export const COW_HOOK_GAS = "500000";
/** How long an order may wait to be filled. Past it nothing has happened: the approval never ran. */
export const COW_VALID_S = 5 * 60;

export type CowOrder = { sellToken: Address; buyToken: Address; receiver: Address; sellAmount: bigint; buyAmount: bigint; validTo: number; appData: Hex };

/** What the wallet signs: CoW's own typed order. Always a sell of the whole amount, no fee field (it comes out of the price). */
export function cowDigest(chainId: number, o: CowOrder): Hex {
  return hashTypedData({
    domain: { name: "Gnosis Protocol", version: "v2", chainId, verifyingContract: COW_SETTLEMENT },
    types: {
      Order: [
        { name: "sellToken", type: "address" }, { name: "buyToken", type: "address" }, { name: "receiver", type: "address" },
        { name: "sellAmount", type: "uint256" }, { name: "buyAmount", type: "uint256" }, { name: "validTo", type: "uint32" },
        { name: "appData", type: "bytes32" }, { name: "feeAmount", type: "uint256" }, { name: "kind", type: "string" },
        { name: "partiallyFillable", type: "bool" }, { name: "sellTokenBalance", type: "string" }, { name: "buyTokenBalance", type: "string" },
      ],
    },
    primaryType: "Order",
    message: { ...o, feeAmount: 0n, kind: "sell", partiallyFillable: false, sellTokenBalance: "erc20", buyTokenBalance: "erc20" },
  });
}

/** The order's app data: the approval as its one pre-hook. The hash goes in the order, the text to CoW. */
export function cowAppData(safe: Address, callData: Hex): { json: string; hash: Hex } {
  const json = JSON.stringify({ appCode: "Instant Wallet", metadata: { hooks: { pre: [{ target: safe, callData, gasLimit: COW_HOOK_GAS }] } }, version: "1.3.0" });
  return { json, hash: keccak256(toHex(json)) };
}

/** The approval: the Safe lets CoW take exactly what is sold. Signed, never sent by us: the solver runs it. */
export const cowApproveTx = (token: Address, amount: bigint, nonce: bigint): SafeTx =>
  batch([{ to: token, value: 0n, data: encodeFunctionData({ abi: abi.erc20, functionName: "approve", args: [COW_VAULT_RELAYER, amount] }) }], nonce);

export const cowToken = (a: Address): Address => (a === zeroAddress ? COW_NATIVE : a);

/** A Safe tx that is nothing but a CoW order's approval: the swap it was signed for (Activity says "Swap · CoW"). */
export const isCowApproval = (calls: Call[]) =>
  calls.length === 1 && calls[0].value === 0n && calls[0].data.length === 138 && calls[0].data.toLowerCase().startsWith("0x095ea7b3" + "0".repeat(24) + COW_VAULT_RELAYER.slice(2).toLowerCase());
