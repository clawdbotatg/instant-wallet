import { tooMany } from "@/lib/limit";
import { NextRequest, NextResponse } from "next/server";
import { type Address, type Hex, getAddress, isAddress, isHex, keccak256, toHex, zeroAddress } from "viem";
import { chainById } from "@/lib/chains";
import { COW_HOOK_GAS, COW_VALID_S, cowAppData, cowToken, cowUrl } from "@/lib/safe/cow";

export const dynamic = "force-dynamic";

/**
 * CoW Protocol for the Swap screen (lib/safe/cow.ts, docs/SWAP.md): the browser talks to us, we talk to api.cow.fi.
 *   POST { op: "quote", chainId, sellToken, buyToken, amount, safe? }   → { buyAmount, feeAmount }
 *   POST { op: "order", chainId, safe, sellToken, buyToken, sellAmount, buyAmount, validTo, appData, signature } → { uid }
 *   GET  ?chainId=100&uid=0x…                                            → { status, hash? }
 * An order is only ever a sell from a wallet to itself, with one pre-hook: a call on that same wallet (its approval).
 * With no `safe` a quote is asked for an address that is nobody's: CoW learns the wallet only on a swap it wins.
 */
const NOBODY = "0x1111111111111111111111111111111111111111";
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const num = (s: unknown) => typeof s === "string" && /^\d{1,78}$/.test(s);

async function cow(chainId: number, path: string, body?: unknown): Promise<{ ok: boolean; status: number; j: any }> {
  const r = await fetch(cowUrl(chainId)! + path, {
    ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
  });
  const text = await r.text();
  let j: any = null;
  try {
    j = JSON.parse(text);
  } catch {}
  return { ok: r.ok, status: r.status, j: j ?? text };
}
/** CoW's refusals in our words: one short line. */
function why(j: any): string {
  const t = String(j?.errorType || "");
  if (t === "SellAmountDoesNotCoverFee") return "Too little to swap this way.";
  if (t === "NoLiquidity" || t === "UnsupportedToken") return "No CoW route for this swap.";
  if (t === "InsufficientBalance") return "Not enough of that coin.";
  return String(j?.description || j?.errorType || "CoW didn't answer.").slice(0, 120);
}

export async function POST(req: NextRequest) {
  if (await tooMany(req, "swap-cow", 600, 3600)) return bad("Too many. Wait a bit.", 429);
  try {
    const b = await req.json();
    const chainId = Number(b.chainId);
    if (!chainById(chainId) || !cowUrl(chainId)) return bad("chain not enabled");
    if (!isAddress(b.sellToken) || !isAddress(b.buyToken) || b.sellToken === zeroAddress) return bad("bad request");
    const sellToken = getAddress(b.sellToken), buyToken = cowToken(getAddress(b.buyToken));
    if (sellToken === buyToken) return bad("bad request");

    if (b.op === "quote") {
      if (!num(b.amount) || (b.safe && !isAddress(b.safe))) return bad("bad request");
      const from = getAddress(b.safe || NOBODY);
      // the approval isn't signed yet: a hook of the same size, so the cost of running it is in the price
      const app = cowAppData(from, "0x");
      const r = await cow(chainId, "/quote", { sellToken, buyToken, from, receiver: from, sellAmountBeforeFee: b.amount, kind: "sell", signingScheme: "eip1271", onchainOrder: false, appData: app.json, appDataHash: app.hash, priceQuality: "optimal" });
      if (!r.ok) return bad(why(r.j), 502);
      const q = r.j.quote;
      if (getAddress(q.sellToken) !== sellToken || getAddress(q.buyToken) !== buyToken) throw new Error("CoW quoted another coin");
      if (BigInt(q.sellAmount) + BigInt(q.feeAmount) !== BigInt(b.amount)) throw new Error("CoW changed the amount");
      return NextResponse.json({ buyAmount: String(q.buyAmount), feeAmount: String(q.feeAmount) });
    }

    if (b.op === "order") {
      if (!isAddress(b.safe) || !num(b.sellAmount) || !num(b.buyAmount) || !isHex(b.signature) || typeof b.appData !== "string" || b.appData.length > 20_000) return bad("bad request");
      const safe = getAddress(b.safe);
      const validTo = Number(b.validTo), now = Math.floor(Date.now() / 1000);
      if (!Number.isInteger(validTo) || validTo < now || validTo > now + COW_VALID_S + 120) return bad("bad request");
      // the one hook is a call on the wallet itself (its signed approval): never anyone else's contract
      const pre = JSON.parse(b.appData)?.metadata?.hooks?.pre;
      if (!Array.isArray(pre) || pre.length !== 1 || !isAddress(pre[0]?.target) || getAddress(pre[0].target) !== safe || !isHex(pre[0]?.callData) || pre[0].gasLimit !== COW_HOOK_GAS) return bad("bad request");
      const r = await cow(chainId, "/orders", {
        sellToken, buyToken, receiver: safe, sellAmount: b.sellAmount, buyAmount: b.buyAmount, validTo, feeAmount: "0", kind: "sell", partiallyFillable: false,
        sellTokenBalance: "erc20", buyTokenBalance: "erc20", appData: b.appData, appDataHash: keccak256(toHex(b.appData as string)), signingScheme: "eip1271", signature: b.signature as Hex, from: safe as Address,
      });
      if (!r.ok || typeof r.j !== "string") return bad(why(r.j), 502);
      return NextResponse.json({ uid: r.j });
    }
    return bad("op?");
  } catch (e: any) {
    return bad(e?.name === "TimeoutError" ? "CoW didn't answer in time" : e?.message || "failed", 502);
  }
}

export async function GET(req: NextRequest) {
  if (await tooMany(req, "swap-cow-status", 1200, 3600)) return bad("Too many. Wait a bit.", 429);
  const q = req.nextUrl.searchParams;
  const chainId = Number(q.get("chainId")), uid = q.get("uid") || "";
  if (!cowUrl(chainId) || !/^0x[0-9a-fA-F]{112}$/.test(uid)) return bad("bad request");
  try {
    const o = await cow(chainId, `/orders/${uid}`);
    if (!o.ok) return NextResponse.json({ status: "open" }); // just posted: not listed yet
    const status = String(o.j.status); // open | fulfilled | expired | cancelled
    let hash: string | undefined;
    if (status === "fulfilled") hash = (await cow(chainId, `/trades?orderUid=${uid}`)).j?.[0]?.txHash;
    return NextResponse.json({ status, hash, got: o.j.executedBuyAmount });
  } catch {
    return NextResponse.json({ status: "open" });
  }
}
