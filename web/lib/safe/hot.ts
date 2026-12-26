import { type Address, type Hex, getAddress } from "viem";
import { type SafeTx, type Sig, ecdsaSig, safeMessageTypedData, safeTxTypedData } from "./core";
import { CHAINS, chainById, publicClient } from "../chains";
import { Late } from "./sending";

/**
 * The hot wallet: MetaMask, Rainbow, any browser wallet. It only ever signs Safe transactions and Safe messages as
 * typed data; it needs no gas unless you send a transaction yourself (`hotSend`).
 *
 * A browser can have several (MetaMask and Rainbow): each announces itself (EIP-6963), and `window.ethereum` is only
 * whichever won. We ask them all and use the one that holds the signer's address (Austin 11-12: the signer was in
 * one wallet, `window.ethereum` was the other, and the tx couldn't be signed).
 */
type Provider = { request(a: { method: string; params?: unknown }): Promise<any> };
const found: { p: Provider; name: string }[] = [];
if (typeof window !== "undefined") {
  window.addEventListener("eip6963:announceProvider", (e: any) => {
    const p = e?.detail?.provider;
    if (p && !found.some(f => f.p === p)) found.push({ p, name: e.detail.info?.name || "Your wallet" });
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}
function wallets(): { p: Provider; name: string }[] {
  if (typeof window === "undefined") return [];
  const w = (window as any).ethereum as Provider | undefined;
  const all = found.length ? [...found] : w ? [{ p: w, name: "Your wallet" }] : [];
  // the one used last first (it executes, it signs again), then the page's own
  return all.sort((x, y) => Number(y.p === last) - Number(x.p === last) || Number(y.p === w) - Number(x.p === w));
}
let last: Provider | undefined;
export const hotAvailable = () => wallets().length > 0;

/** The wallet that holds one of `expect` (any account, when none is asked for), and that address. Wallets already
 * connected are asked first, with no popup; then each one is asked to connect. */
async function pick(expect: Address[] = []): Promise<{ p: Provider; who: Address }> {
  const all = wallets();
  if (!all.length) throw new Error("No browser wallet here. Use a browser with one, or your wallet app.");
  const want = expect.map(a => a.toLowerCase());
  const match = (as: unknown) => {
    const list = Array.isArray(as) ? (as as string[]) : [];
    return want.length ? list.find(a => want.includes(a.toLowerCase())) : list[0];
  };
  const use = (p: Provider, a: string) => ((last = p), { p, who: getAddress(a) });
  for (const { p } of all) {
    const a = match(await p.request({ method: "eth_accounts" }).catch(() => []));
    if (a) return use(p, a);
  }
  const on: string[] = [];
  for (const { p, name } of all) {
    const as = await p.request({ method: "eth_requestAccounts" }).catch(() => []);
    const a = match(as);
    if (a) return use(p, a);
    if (Array.isArray(as) && as[0]) on.push(`${name} is on ${getAddress(as[0])}`);
  }
  if (!want.length) throw new Error("Connect your browser wallet first.");
  throw new Error(`Switch your wallet to ${expect.join(" or ")}${on.length ? ` (${on.join(", ")})` : ""}.`);
}

/** The browser wallet here that `a` is connected in (its name: MetaMask, Rainbow), or null. Asks each one quietly
 * (eth_accounts: no popup). One disconnected here stays null until it's connected again. */
const dropped = new Set<string>();
export async function hotName(a: Address): Promise<string | null> {
  if (dropped.has(a.toLowerCase())) return null;
  for (const { p, name } of wallets()) {
    const as = await p.request({ method: "eth_accounts" }).catch(() => []);
    if (Array.isArray(as) && as.some((x: string) => x.toLowerCase() === a.toLowerCase())) return name === "Your wallet" ? "Browser wallet" : name;
  }
  return null;
}
export const hotHas = async (a: Address) => (await hotName(a)) !== null;

/** Disconnect `a`: the wallet is asked to take this site's access back (MetaMask does; one that can't is just
 * left alone here until Connect is tapped again). */
export async function hotDrop(a: Address) {
  for (const { p } of wallets()) {
    const as = await p.request({ method: "eth_accounts" }).catch(() => []);
    if (Array.isArray(as) && as.some((x: string) => x.toLowerCase() === a.toLowerCase()))
      await p.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }).catch(() => {});
  }
  dropped.add(a.toLowerCase());
}

/** Connect, and say which address: one of `expect` when given (it fails, in words, if no wallet here holds one). */
export async function connectHot(expect?: Address[]): Promise<Address> {
  const { who } = await pick(expect);
  dropped.delete(who.toLowerCase());
  return who;
}

async function onChain(p: Provider, chainId: number) {
  // MetaMask refuses typed data for a chain other than the one it's on
  const want = "0x" + chainId.toString(16);
  const on = await p.request({ method: "eth_chainId" }).catch(() => null); // couldn't ask: switch anyway, never assume it's on the right one
  if (on === want) return;
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: want }] });
  } catch (e: any) {
    if (e?.code === 4902) throw new Error(`Add ${chainById(chainId)?.name ?? "this network"} to your browser wallet first.`);
    throw e;
  }
}

/** Put the wallet that holds `a` on this network now (at Connect, and the Switch button). `force`: ask the wallet
 * even when it says it's there already (Austin 11-15: the button always makes the call). */
export async function hotSwitch(a: Address, chainId: number, force = false) {
  const { p } = await pick([a]);
  if (!force) return onChain(p, chainId);
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x" + chainId.toString(16) }] });
  } catch (e: any) {
    if (e?.code === 4902) throw new Error(`Add ${chainById(chainId)?.name ?? "this network"} to your browser wallet first.`);
    throw e;
  }
}

/** The network the wallet that holds `a` is on now (no popup), or null. */
export async function hotChain(a: Address): Promise<number | null> {
  for (const { p } of wallets()) {
    const as = await p.request({ method: "eth_accounts" }).catch(() => []);
    if (!Array.isArray(as) || !as.some((x: string) => x.toLowerCase() === a.toLowerCase())) continue;
    const id = await p.request({ method: "eth_chainId" }).catch(() => null);
    return id ? Number(id) : null;
  }
  return null;
}

/**
 * The wallet's own node for this network refused it (Austin 11-15: "RPC 0x89 Custom eth_getBlockByNumber:
 * Unauthorized": the RPC saved in MetaMask for Polygon had a dead key). The wallet reads and sends through that
 * node, and only its owner can pick another: wallet_addEthereumChain for a network MetaMask already has adds our
 * URL to its list but keeps the old one as the default (read in metamask-extension's add-ethereum-chain.ts, 11-15;
 * tried, and it changed nothing). So: say exactly where to change it.
 */
// "gas required exceeds allowance (0)", "insufficient funds": the sender can't pay the fee; that is not the node
// (Austin 11-16: MetaMask prefixes every node error with "RPC 0x2105 Custom", so it read as a bad Base RPC)
const noGasMoney = (e: any) => /exceeds allowance|insufficient funds/i.test(String(e?.message || e));
const nodeRefused = (e: any) => e?.code !== 4001 && !noGasMoney(e) && /unauthorized|forbidden|\b40[13]\b|\b429\b|rate limit|failed to fetch|RPC /i.test(String(e?.message || e));
/**
 * The transaction goes to the wallet with its gas worked out here, through our node (Austin 11-15: MetaMask, given
 * none, asks its own node for the latest block to work it out, eth_getBlockByNumber, and his said Unauthorized;
 * with `gas` in the request MetaMask skips that read: its transaction-controller, utils/gas.ts getGas). One that
 * would fail says so here, before the wallet opens. If the wallet's node still refuses, once more with the gas
 * price from our node too, so the wallet has nothing left to read before it sends.
 */
async function sendTx(p: Provider, chainId: number, tx: { from: Address; to: Address; data: Hex; value?: Hex }): Promise<Hex> {
  const pc = publicClient(chainId);
  const hex = (n: bigint) => "0x" + n.toString(16);
  const est = await pc.estimateGas({ account: tx.from, to: tx.to, data: tx.data, value: tx.value ? BigInt(tx.value) : 0n });
  const gas = (est * 13n) / 10n + 10_000n;
  const withGas = { ...tx, gas: hex(gas) };
  // the browser wallet pays the fee itself: with too little of the network's coin, say so before the wallet opens
  // (Austin 11-16: 0 ETH on Base came back as "gas required exceeds allowance (0)", blamed on the RPC)
  const [bal, fee] = await Promise.all([pc.getBalance({ address: tx.from }), pc.estimateFeesPerGas().catch(() => null)]);
  const value = tx.value ? BigInt(tx.value) : 0n;
  const need = gas * (fee?.maxFeePerGas ?? fee?.gasPrice ?? 0n) + value;
  if (bal < need) throw new Error(await shortOfGas(chainId, tx.from, bal, need));
  const send = (t: unknown) => p.request({ method: "eth_sendTransaction", params: [t] }) as Promise<Hex>;
  try {
    return await send(withGas);
  } catch (e: any) {
    if (noGasMoney(e)) throw new Error(await shortOfGas(chainId, tx.from, bal, need));
    if (!nodeRefused(e)) throw e;
    let first: any = e;
    try {
      const f = await pc.estimateFeesPerGas();
      const fees = f.maxFeePerGas ? { maxFeePerGas: hex(f.maxFeePerGas), maxPriorityFeePerGas: hex(f.maxPriorityFeePerGas ?? 0n) } : { gasPrice: hex(f.gasPrice!) };
      return await send({ ...withGas, ...fees });
    } catch (e2: any) {
      if (e2?.code === 4001) throw e2;
      if (nodeRefused(e2)) first = e2;
    }
    const net = chainById(chainId)?.name ?? "this network";
    // the proof, said: does the wallet's node answer anything at all? (Austin 11-15: his answered Unauthorized to
    // every read, the block number too; five tries here could not have worked)
    const dead = await p.request({ method: "eth_blockNumber" }).then(() => false, () => true);
    throw new Error(
      dead
        ? `Your browser wallet's ${net} RPC is down ("${String(first?.message || first).slice(0, 60)}"). In the wallet: Networks, ${net}, Edit, pick another RPC URL.`
        : `Your browser wallet's ${net} RPC refused this ("${String(first?.message || first).slice(0, 80)}"). In the wallet: Networks, ${net}, Edit, pick another RPC URL.`,
    );
  }
}

/** Says which network to move the coin from (Austin 11-16: "I need to move ETH to Base, the error should say
 * that"): the network where this wallet holds the most of the same coin. */
async function shortOfGas(chainId: number, who: Address, bal: bigint, need: bigint) {
  const c = chainById(chainId);
  const sym = c?.native.symbol ?? "ETH", net = c?.name ?? "this network";
  const others = await Promise.all(
    CHAINS.filter(o => o.id !== chainId && o.native.symbol === sym).map(o =>
      Promise.race([publicClient(o.id).getBalance({ address: who }), new Promise<bigint>(r => setTimeout(() => r(0n), 4000))])
        .catch(() => 0n)
        .then(b => ({ o, b })),
    ),
  );
  const best = others.filter(x => x.b > need).sort((x, y) => (y.b > x.b ? 1 : -1))[0];
  return `${bal === 0n ? "No" : "Not enough"} ${sym} on ${net} for gas.${best ? ` Move some from ${best.o.name}.` : ""}`;
}

/** Send a transaction from the browser wallet itself (it pays the gas): no relay. */
export async function hotSend(chainId: number, to: Address, data: Hex): Promise<Hex> {
  const { p, who } = await pick();
  await onChain(p, chainId);
  return sendTx(p, chainId, { from: who, to, data });
}

/** A plain transaction from `from` itself: only when a browser wallet here holds that address (a wallet opened to
 * watch that you also have in MetaMask). It fails, in words, when none does. */
export async function hotCall(chainId: number, from: Address, c: { to: Address; value: bigint; data: Hex }): Promise<Hex> {
  const { p, who } = await pick([from]);
  await onChain(p, chainId);
  return sendTx(p, chainId, { from: who, to: c.to, data: c.data, value: ("0x" + c.value.toString(16)) as Hex });
}

/**
 * Several calls as ONE request (EIP-5792 wallet_sendCalls, atomic): one popup for a swap's approve + swap + reset,
 * all or nothing. Only where the wallet says it can already (atomic "supported": a MetaMask smart account, as
 * bearbuyer.eth on Arbitrum). "ready" means the wallet would turn the address into a smart account first: that's
 * the owner's choice in the wallet, not ours, so it goes call by call. null: not here, go call by call.
 */
export async function hotBatch(chainId: number, from: Address, calls: { to: Address; value: bigint; data: Hex }[]): Promise<Hex | null> {
  const { p, who } = await pick([from]);
  const id = "0x" + chainId.toString(16);
  const caps = await p.request({ method: "wallet_getCapabilities", params: [who, [id]] }).catch(() => null);
  const c = caps?.[id] ?? caps?.[chainId];
  if (!(c?.atomic?.status === "supported" || c?.atomicBatch?.supported === true)) return null;
  await onChain(p, chainId);
  const sent = await p.request({
    method: "wallet_sendCalls",
    params: [{ version: "2.0.0", chainId: id, from: who, atomicRequired: true, calls: calls.map(x => ({ to: x.to, data: x.data, value: "0x" + x.value.toString(16) })) }],
  });
  const ref = typeof sent === "string" ? sent : sent?.id;
  // its status until it's in a block: 100 pending, 200 confirmed, 400+ failed (EIP-5792 v2; v1 said PENDING/CONFIRMED)
  for (const end = Date.now() + 180_000; Date.now() < end; await new Promise(r => setTimeout(r, 1500))) {
    const s = await p.request({ method: "wallet_getCallsStatus", params: [ref] }).catch(() => null);
    if (!s) continue;
    const hash = s.receipts?.[s.receipts.length - 1]?.transactionHash as Hex | undefined;
    if ((s.status === 200 || s.status === "CONFIRMED") && hash) return hash;
    if (typeof s.status === "number" && s.status >= 400) throw new Error(`It failed${hash ? ` on chain (${hash.slice(0, 10)}…)` : " in the wallet"}.`);
  }
  throw new Late("The wallet didn't say it went out in 3 minutes. Check the wallet's activity."); // Late: it may be out, never back to Sign
}

/** A site's message signed by `from` itself, a plain address (a wallet opened to watch): the wallet that holds it
 * signs the site's own request, text (personal_sign) or typed data, as it would on the site. */
export async function hotSignAs(chainId: number, from: Address, m: { raw?: Hex; json?: string }): Promise<Hex> {
  const { p, who } = await pick([from]);
  if (m.json) {
    // MetaMask signs typed data only on the network its domain names
    const named = Number(JSON.parse(m.json)?.domain?.chainId ?? 0);
    await onChain(p, named || chainId);
    return (await p.request({ method: "eth_signTypedData_v4", params: [who, m.json] })) as Hex;
  }
  if (!m.raw) throw new Error("Nothing to sign.");
  return (await p.request({ method: "personal_sign", params: [m.raw, who] })) as Hex;
}

export async function hotSign(chainId: number, safe: Address, t: SafeTx, expect: Address): Promise<Sig> {
  return hotSignTyped(chainId, safeTxTypedData(chainId, safe, t), expect);
}

/** A SafeMessage (a site's message, ERC-1271): the same typed-data signature, over the message's hash. */
export async function hotSignMessage(chainId: number, safe: Address, hash: Hex, expect: Address): Promise<Sig> {
  return hotSignTyped(chainId, safeMessageTypedData(chainId, safe, hash), expect);
}

async function hotSignTyped(chainId: number, typed: unknown, expect: Address): Promise<Sig> {
  const { p, who } = await pick([expect]);
  await onChain(p, chainId);
  const sig = (await p.request({ method: "eth_signTypedData_v4", params: [who, JSON.stringify(typed)] })) as Hex;
  return ecdsaSig(who, sig);
}
