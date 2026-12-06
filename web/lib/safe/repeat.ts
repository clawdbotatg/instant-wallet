import { type Address, type Hex, domainSeparator, encodeFunctionData, parseAbi } from "viem";
import { FALLBACK_HANDLER } from "./config";
import { COW_SETTLEMENT } from "./cow";
import { type Call, selfCall } from "./core";

/**
 * Repeating orders (Austin 12-06: "Every day, I want to buy x amount of eth with my USDC"; the Daily app in
 * instant-wallet-apps). They are CoW Protocol's TWAP: one standing order in ComposableCoW, and at each fill the
 * settlement contract asks the wallet (ERC-1271) whether that part is real. The wallet's fallback handler answers
 * that, so the wallet moves to Safe's ExtensibleFallbackHandler and names ComposableCoW as the checker of CoW
 * orders, and of nothing else. Everything else it is asked to sign is checked as before: by the signers.
 *
 * An app can't make this change (no call into the wallet itself): Settings does, on its own screen.
 * Proven on Base and Ethereum forks against a Safe 1.5: instant-wallet-apps tools/daily-fork.mts.
 */
/** Safe 1.5.0's ExtensibleFallbackHandler (safe-deployments), the same address on Base and Ethereum. */
export const EXT_HANDLER: Address = "0x85a8ca358D388530ad0fB95D0cb89Dd44Fc242c3";
export const COMPOSABLE_COW: Address = "0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74";
/** Where the Daily app runs. */
export const REPEAT_CHAINS = [8453, 1];

export const repeatAbi = parseAbi([
  "function setFallbackHandler(address handler)",
  "function setDomainVerifier(bytes32 domainSeparator, address newVerifier)",
  "function domainVerifiers(address safe, bytes32 domainSeparator) view returns (address)",
]);
export const cowDomain = (chainId: number): Hex => domainSeparator({ domain: { name: "Gnosis Protocol", version: "v2", chainId, verifyingContract: COW_SETTLEMENT } });

const handlerCall = (safe: Address, h: Address) => selfCall(safe, encodeFunctionData({ abi: repeatAbi, functionName: "setFallbackHandler", args: [h] }));
const checkerCall = (chainId: number, safe: Address) => selfCall(safe, encodeFunctionData({ abi: repeatAbi, functionName: "setDomainVerifier", args: [cowDomain(chainId), COMPOSABLE_COW] }));

/** On: the new handler, then ComposableCoW as the checker of CoW orders. Off: back to the handler the wallet began on. */
export const repeatCalls = (chainId: number, safe: Address, on: boolean): Call[] => (on ? [handlerCall(safe, EXT_HANDLER), checkerCall(chainId, safe)] : [handlerCall(safe, FALLBACK_HANDLER)]);

/** Which of those three exact calls this is, or null: the only handler changes the wallet names and the relay sends. */
export function repeatCall(chainId: number, safe: Address, c: Call): "on" | "checker" | "off" | null {
  if (c.to.toLowerCase() !== safe.toLowerCase() || c.value !== 0n) return null;
  const d = c.data.toLowerCase();
  if (d === handlerCall(safe, EXT_HANDLER).data.toLowerCase()) return "on";
  if (d === handlerCall(safe, FALLBACK_HANDLER).data.toLowerCase()) return "off";
  if (d === checkerCall(chainId, safe).data.toLowerCase()) return "checker";
  return null;
}
