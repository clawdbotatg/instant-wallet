import { type Address, type Hex, domainSeparator, encodeFunctionData, parseAbi } from "viem";
import { FALLBACK_HANDLER } from "./config";
import { COW_SETTLEMENT } from "./cow";
import { type Call, SENTINEL, abi, selfCall } from "./core";

/**
 * Standing orders (Austin 12-06: "Every day, I want to buy x amount of eth with my USDC"; the Daily app in
 * instant-wallet-apps). They are CoW Protocol's TWAP: one standing order in ComposableCoW, and at each fill the
 * settlement contract asks the wallet (ERC-1271) whether that part is real. The wallet's fallback handler answers
 * that, so the wallet moves to Safe's ExtensibleFallbackHandler and names ComposableCoW as the checker of CoW
 * orders, and of nothing else. Everything else it is asked to sign is checked as before: by the signers.
 *
 * An app can't make this change (no call into the wallet itself): the wallet does, from a bar over the app; Revoke turns it off.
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

/**
 * Allowances (Austin 12-06, the Allowance app in instant-wallet-apps): Safe's own AllowanceModule v0.1.0, the one
 * behind Safe{Wallet}'s spending limits, the same address on Base and Ethereum. On, another wallet can take what the
 * owner gave it (a coin, an amount, a period) and nothing else. The wallet turns the module on (a bar over the app) and off (Revoke); the app sets
 * the allowances. Proven with two Safes 1.5 on forks: instant-wallet-apps tools/allowance-fork.mts.
 */
export const ALLOWANCE_MODULE: Address = "0xCFbFaC74C26F8647cBDb8c5caf80BB5b32E43134";
/** On: enable the module. Off: disable it (`modules` is the wallet's list, in the chain's order). */
export function allowanceCalls(safe: Address, on: boolean, modules: Address[]): Call[] {
  if (on) return [selfCall(safe, encodeFunctionData({ abi: abi.safe, functionName: "enableModule", args: [ALLOWANCE_MODULE] }))];
  const i = modules.findIndex(m => m.toLowerCase() === ALLOWANCE_MODULE.toLowerCase());
  if (i < 0) return [];
  return [selfCall(safe, encodeFunctionData({ abi: abi.safe, functionName: "disableModule", args: [i === 0 ? SENTINEL : modules[i - 1], ALLOWANCE_MODULE] }))];
}
