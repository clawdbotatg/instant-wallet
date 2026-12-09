// Standing orders (lib/safe/repeat.ts): the only handler changes the wallet names and the relay sends are the three
// exact calls the wallet makes. Any other handler, checker or CoW domain is not one of them.
//   npx tsx tools/repeat-check.mts
import { encodeFunctionData, type Address } from "viem";
import { FALLBACK_HANDLER } from "../lib/safe/config";
import { describe } from "../lib/safe/describe";
import { ALLOWANCE_MODULE, COMPOSABLE_COW, EXT_HANDLER, allowanceCalls, cowDomain, repeatAbi, repeatCall, repeatCalls } from "../lib/safe/repeat";

const safe: Address = "0x1add000000000000000000000000000000001add", evil: Address = "0x2222222222222222222222222222222222222222";
let fails = 0;
const ok = (c: boolean, m: string) => (console.log(`${c ? "PASS" : "FAIL"} ${m}`), c || fails++);
const self = (functionName: any, args: any[]) => ({ to: safe, value: 0n, data: encodeFunctionData({ abi: repeatAbi, functionName, args } as any) });

const on = repeatCalls(8453, safe, true), off = repeatCalls(8453, safe, false);
ok(on.length === 2 && repeatCall(8453, safe, on[0]) === "on" && repeatCall(8453, safe, on[1]) === "checker", "on: the handler, then the checker");
ok(off.length === 1 && repeatCall(8453, safe, off[0]) === "off", "off: back to the first handler");
ok(repeatCall(8453, safe, self("setFallbackHandler", [evil])) === null, "another handler is not it");
ok(repeatCall(8453, safe, self("setDomainVerifier", [cowDomain(8453), evil])) === null, "another checker is not it");
ok(repeatCall(8453, safe, self("setDomainVerifier", [cowDomain(1), COMPOSABLE_COW])) === null, "another network's CoW domain is not it");
ok(repeatCall(8453, safe, { ...on[0], value: 1n }) === null && repeatCall(8453, evil, on[0]) === null, "with ETH, or on another wallet, is not it");
ok(repeatCall(8453, safe, self("setFallbackHandler", [EXT_HANDLER])) === "on" && repeatCall(8453, safe, self("setFallbackHandler", [FALLBACK_HANDLER])) === "off", "the two handlers by address");
ok(/Turn on standing orders/.test(describe(8453, safe, on[0])) && /ComposableCoW/.test(describe(8453, safe, on[1])) && /Turn off standing orders/.test(describe(8453, safe, off[0])), "the card names each");
ok(/Set a fallback handler/.test(describe(8453, safe, self("setFallbackHandler", [evil]))), "another handler keeps its plain name");
ok(/⚠️/.test(describe(8453, safe, self("setDomainVerifier", [cowDomain(8453), evil]))), "another checker is a warning");
// allowances: Safe's AllowanceModule on and off
const other: Address = "0x088f6cfD8BB1dDb1BB069CCb3fc1A98927D233f2";
const aOn = allowanceCalls(safe, true, []), aOff = allowanceCalls(safe, false, [other, ALLOWANCE_MODULE]), aOff0 = allowanceCalls(safe, false, [ALLOWANCE_MODULE, other]);
ok(aOn.length === 1 && /Turn on allowances/.test(describe(8453, safe, aOn[0])), "allowances on: one call, named");
ok(aOff.length === 1 && /Turn off allowances/.test(describe(8453, safe, aOff[0])) && aOff[0].data.toLowerCase().includes(other.slice(2).toLowerCase()), "allowances off: named, after the module before it in the list");
ok(aOff0[0].data.includes("0000000000000000000000000000000000000001" + "000000000000000000000000" + ALLOWANCE_MODULE.slice(2).toLowerCase()), "first in the list: after the list's start");
ok(allowanceCalls(safe, false, [other]).length === 0, "not on: nothing to turn off");
console.log(fails ? `${fails} FAILED` : "all good");
process.exit(fails ? 1 : 0);
