"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { type Address, type Hex, formatUnits, keccak256, toHex, zeroAddress } from "viem";
import { chainById, publicClient } from "@/lib/chains";
import type { Asset } from "@/lib/types";
import { MULTICALL3 } from "@/lib/safe/config";
import { callsOf, relayFee } from "@/lib/safe/describe";
import { type Sending, onSending, sendingNow } from "@/lib/safe/sending";
import { type Move, chainHistory, inTokens, moved, moves } from "clear-signing-safe-kit";
import { isCowApproval } from "@/lib/safe/cow";
import { Net, Eject, Money, WhatFor, When, Who } from "../bits";
import { type Line, Lines, explainCalls, intents } from "./WhatItDoes";

type Row = { chainId: number; at: string; hash?: string; link?: string; pay: Move[]; get: Move[]; words?: Line[]; from?: string | null; failed?: boolean }; // from: who sent money in; null: not known ("Received")
const SHOW = 6;
/** Money that just came in, seen in the balance (read every few seconds) before the chain's history has been read. */
export type Just = { id: number; chainId: number; at: number; get: Move; usd?: number };
let justId = 1;

/** The last list this browser showed for a wallet, so Activity is there the moment Home opens (the chain read takes 2–3 s). */
const KEPT = "iws:activity:";
function kept(key: string): Row[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEPT + key) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function keep(key: string, rows: Row[]) {
  try {
    localStorage.setItem(KEPT + key, JSON.stringify(rows));
  } catch {}
}

/**
 * Home: the last few things this wallet did and got, on every network it's on, newest first. From the chain itself
 * (clear-signing-safe-kit chainHistory, as wedgie.dev's Activity): runs, and money in from the main tokens only (a
 * 0-value or unknown-token "transfer" is address poisoning). Each run leads with what it was for, in clear signing's
 * words (Austin 10-30: red and green alone don't say why); what it moved (its receipt, the fee apart) sits small under it.
 * Read again on every `tick` (Home's refresh: a sheet closed, a pull, back to the app), when something this page sent
 * lands, and when a balance goes up. A read after the first asks the chain only for the blocks since (the kit keeps
 * the rest) and a row once made is kept, so it costs a call or two. What it's still sending sits on top, "Executing…"
 * (lib/safe/sending.ts). Money in shows the moment the balance has it (`live`: a balance read now, not last open's),
 * who from when the chain read lands. `undeployed`: networks with no Safe yet, so no logs: money in there is asked of
 * Alchemy's transfers (`watched`: all of them, not just the ones holding something). `onIn`: told of money in as it's seen (the receive code says it).
 */
export function Activity({ safe, chains, undeployed = [], watched, assets, late, live, tick, onIn }: { safe: Address; chains: number[]; undeployed?: number[]; watched?: boolean; assets: Asset[]; late?: number[]; live?: boolean; tick?: number; onIn?: (got: Just[]) => void }) {
  const [by, setBy] = useState<{ key: string; rows: Record<number, Row[]> }>({ key: "", rows: {} });
  const [out, setOut] = useState<Sending[]>([]);
  const [just, setJust] = useState<Just[]>([]);
  const [landed, setLanded] = useState(0);
  // networks with no Safe that hold something: the only ones worth asking. A watched address asks them all: a plain
  // one may have sent everything it had on a network, and its sends there are its history (Austin 11-16)
  const bare = watched ? undeployed : undeployed.filter(c => assets.some(a => a.chainId === c));
  const key = `${safe}|${chains.join()}|${bare.join()}`;
  const later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const asked = useRef<{ safe: string; tick?: number; landed: number; got: Map<string, { at: number; p: Promise<Row[]> }> }>({ safe: "", landed: 0, got: new Map() });
  const hot = useRef(new Set<number>()); // the networks the last read() was for
  // read these networks now, and again a beat later (a node can answer the receipt, or the balance, a block before its logs)
  const read = (on: number[]) => {
    hot.current = new Set(on);
    setLanded(n => n + 1);
    clearTimeout(later.current);
    later.current = setTimeout(() => setLanded(n => n + 1), 5_000);
  };
  useEffect(() => {
    const off = onSending(l => {
      setOut(sendingNow());
      if (l) read(sendingNow().map(s => s.chainId));
    });
    // sends this browser kept from before a reload (read here, after the page is up, not while it first draws)
    setOut(sendingNow());
    return () => {
      off();
      clearTimeout(later.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let on = true;
    // each network shows as it answers; one that fails keeps what it showed
    // (a failed read still counts as an answer, or the list would wait for it for good)
    const put = (c: number, r?: Row[]) => on && setBy(b => ({ key: safe, rows: { ...(b.key === safe ? b.rows : {}), [c]: r ?? (b.key === safe ? b.rows[c] : undefined) ?? [] } }));
    // What's asked again, and when (11-20: a few sends and sheets in a minute cost 500: each one read every network,
    // twice). A send that landed or money that came in: only its network. A refresh (a sheet closed, a pull, back to
    // the app): a network with a Safe unless it answered in the last 4 s; one without a Safe (a search of the
    // chain's whole history, the costly read) unless it answered in the last 30 s. More networks found: only those.
    const a = asked.current;
    if (a.safe !== safe) Object.assign(a, { safe, got: new Map() });
    const now = Date.now();
    for (const [k, v] of [...a.got]) {
      const again = (a.landed !== landed && hot.current.has(Number(k.split(":")[1]))) || (a.tick !== tick && now - v.at > (k.startsWith("in:") ? 30_000 : 4_000));
      if (again) a.got.delete(k);
    }
    a.tick = tick;
    a.landed = landed;
    const one = (k: string, make: () => Promise<Row[]>) => {
      let p = a.got.get(k)?.p;
      if (!p) {
        const made = make();
        a.got.set(k, { at: now, p: made });
        made.catch(() => a.got.get(k)?.p === made && a.got.delete(k));
        p = made;
      }
      return p;
    };
    for (const c of chains) one(`ran:${c}`, () => rowsOn(c, safe)).then(r => put(c, r), () => put(c));
    for (const c of bare) one(`in:${c}`, () => insOn(c, safe)).then(r => put(c, r), () => put(c));
    return () => {
      on = false;
    };
  }, [key, tick, landed]); // eslint-disable-line react-hooks/exhaustive-deps
  // Until a network answers, the rows this browser last showed for it stand in, so the list is there the moment Home
  // opens. Nothing saved (a new browser, an empty wallet): nothing shows until there is a row. Grey placeholder rows
  // were tried and taken out: on an empty wallet they flashed and went (Austin, 11-12). `waiting`: the wallet's
  // networks aren't known yet, or one hasn't answered.
  const saved = useMemo(() => kept(safe), [safe]);
  const got = by.key === safe ? by.rows : {};
  const waiting = (!chains.length && !undeployed.length) || [...chains, ...bare].some(c => !(c in got));
  const all = [...Object.values(got).flat(), ...(waiting ? saved.filter(r => !(r.chainId in got)) : [])];
  // dust (under a cent, or under 0.0001 with no price: the one Austin saw was 0.000053 USDC) in from a lookalike of this wallet or of someone it paid (same
  // start and end, not the same address): address poisoning, a fake made so the next send copies it from history.
  // Never shown (Austin 11-17).
  const paid = new Set(all.flatMap(r => (r.words ?? []).flatMap(l => l.text.match(/0x[0-9a-fA-F]{40}/g) ?? [])).map(a => a.toLowerCase()));
  const small = (r: Row) =>
    r.get.every(m => {
      const a = assets.find(x => x.chainId === r.chainId && x.asset.toLowerCase() === (m.token === "eth" ? zeroAddress : m.token));
      return a?.price ? a.price * Number(m.amount) < 0.01 : Number(m.amount) < 0.0001;
    });
  const rows = all.filter(r => !r.from || paid.has(r.from.toLowerCase()) || !small(r) || ![safe, ...paid].some(a => lookalike(r.from!, a))).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, SHOW);
  const list = JSON.stringify(rows);
  useEffect(() => {
    if (!waiting) keep(safe, JSON.parse(list));
  }, [waiting, list, safe]);

  // a balance went up between two reads of now: a row at once, then the chain is read for the rest. Only the coins
  // the chain's history shows (the network's own, the main tokens), never while this page's own send is landing there
  // (a swap's proceeds belong to its row), never a network that didn't answer this time or the last, never on coming back to the tab
  const was = useRef<{ safe: string; bal: Map<string, bigint>; late: number[] } | null>(null);
  const back = useRef(0);
  useEffect(() => {
    const h = () => document.hidden || (back.current = Date.now());
    document.addEventListener("visibilitychange", h);
    return () => document.removeEventListener("visibilitychange", h);
  }, []);
  useEffect(() => {
    if (!live) return void (was.current = null);
    const prev = was.current?.safe === safe ? was.current : null;
    const now = { safe, bal: new Map(assets.map(a => [`${a.chainId}:${a.asset.toLowerCase()}`, BigInt(a.balance)])), late: late ?? [] };
    // a network that didn't answer this time keeps what it last said, so money that came in meanwhile still counts
    // as new on its next answer
    // (the same for one whose every coin is gone at once: far more often a read that failed than a wallet emptied)
    const here = new Set(assets.map(a => a.chainId));
    if (prev) for (const [k, v] of prev.bal) if (now.late.includes(Number(k.split(":")[0])) || !here.has(Number(k.split(":")[0]))) now.bal.set(k, v);
    was.current = now;
    if (!prev) return;
    // just back from away (nothing was read meanwhile): what came in then isn't "now", Home's refresh reads the chain for it
    if (Date.now() - back.current < 10_000) return;
    const add: Just[] = [];
    const had = new Set([...prev.bal.keys()].map(k => Number(k.split(":")[0])));
    for (const a of assets) {
      const tok = a.asset.toLowerCase();
      const info = chainById(a.chainId);
      const main = tok === zeroAddress ? { symbol: info?.native.symbol ?? "ETH", decimals: 18 } : inTokens(a.chainId, info?.usdc)[tok];
      if (!main || now.late.includes(a.chainId)) continue;
      // a network that had nothing and now has several coins didn't just get paid: it's the first time it answered
      if (!had.has(a.chainId) && assets.filter(x => x.chainId === a.chainId).length > 1) continue;
      if (sendingNow().some(s => s.chainId === a.chainId && s.safe.toLowerCase() === safe.toLowerCase())) continue;
      const more = BigInt(a.balance) - (prev.bal.get(`${a.chainId}:${tok}`) ?? 0n);
      if (more > 0n) add.push({ id: justId++, chainId: a.chainId, at: Date.now(), get: { token: tok === zeroAddress ? "eth" : tok, symbol: main.symbol, amount: formatUnits(more, main.decimals) } as Move, usd: a.price ? a.price * Number(formatUnits(more, main.decimals)) : undefined });
    }
    if (!add.length) return;
    setJust(j => [...add, ...j]);
    onIn?.(add); // the receive code, if it's up, says so too
    read(add.map(j => j.chainId));
  }, [assets, late, live, safe]); // eslint-disable-line react-hooks/exhaustive-deps
  // shown until the chain's own row for it is in the list (one on that network from about then), ten minutes at most
  const fresh = just.filter(j => Date.now() - j.at < 600_000 && !rows.some(r => r.chainId === j.chainId && Date.parse(r.at) >= j.at - 120_000));
  // still on its way: this wallet's, and not already in the chain's list
  const ours = out.filter(s => s.safe.toLowerCase() === safe.toLowerCase() && !rows.some(r => s.hash && r.hash === s.hash.toLowerCase()));
  if (!rows.length && !ours.length && !fresh.length)
    return null;
  // dollars at today's price (what the home list uses)
  const usd = (chainId: number, m: Move) => {
    const a = assets.find(x => x.chainId === chainId && x.asset.toLowerCase() === (m.token === "eth" ? zeroAddress : m.token));
    return a?.price ? a.price * Number(m.amount) : undefined;
  };
  return (
    <div className="card stack" style={{ gap: 10 }}>
      <b>Activity</b>
      {ours.map(s => (
        <SendingRow key={`s${s.id}`} s={s} assets={assets} usd={usd} />
      ))}
      {fresh.map(j => (
        <div key={`j${j.id}`} className="recess stack" style={{ gap: 4 }}>
          <span className="fine row" style={{ gap: 5 }}>
            <When at={j.at} /> · <Net chainId={j.chainId} />
          </span>
          <WhatFor>Received</WhatFor>
          <Money amount={j.get.amount} symbol={j.get.symbol} usd={usd(j.chainId, j.get)} size={14} get />
        </div>
      ))}
      {rows.map((r, i) => (
        <div key={r.hash ? `${r.chainId}:${r.hash}` : i} className="recess stack" style={{ gap: 4 }}>
          <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
            <span className="fine row" style={{ gap: 5 }}>
              <When at={r.at} /> · <Net chainId={r.chainId} />
            </span>
            {r.link && <Eject href={r.link} />}
          </div>
          {(r.from !== undefined || r.words) && <WhatFor>{r.from ? <>Received from <From a={r.from} chainId={r.chainId} /></> : r.from === null ? "Received" : <Lines lines={r.words!} chain={r.chainId} />}</WhatFor>}
          {r.failed && <span className="err">⚠️ Failed: nothing moved</span>}
          {(r.pay.length > 0 || r.get.length > 0) && (
            <div className="row" style={{ gap: "2px 12px", flexWrap: "wrap" }}>
              {r.pay.map((m, j) => <Money key={`p${j}`} amount={m.amount} symbol={m.symbol} usd={usd(r.chainId, m)} size={r.from !== undefined || r.words ? 14 : 17} />)}
              {r.get.map((m, j) => <Money key={`g${j}`} amount={m.amount} symbol={m.symbol} usd={usd(r.chainId, m)} size={r.from !== undefined || r.words ? 14 : 17} get />)}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/** One this page sent that isn't on chain yet: slightly see-through until it lands (Austin, 11-12; it was a dashed outline), a spinner and "Executing…" where the date goes, its words
 * (clear signing's, as the rows under it) and what it sends out, read from its own calls. Landed: the same card turns
 * solid where it is (the date, no dashes, no spinner) until the chain's own row takes its place. */
function SendingRow({ s, assets, usd }: { s: Sending; assets: Asset[]; usd: (chainId: number, m: Move) => number | undefined }) {
  const [words, setWords] = useState<Line[] | undefined>();
  useEffect(() => {
    let live = true;
    explainCalls(s.chainId, s.safe, s.calls)
      .then(t => live && setWords(intents(s.chainId, s.safe, s.calls, t, true)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [s]);
  const pay = paysOut(s, assets);
  const link = s.hash && chainById(s.chainId)?.explorer ? `${chainById(s.chainId)!.explorer}/tx/${s.hash}` : undefined;
  return (
    <div className="recess stack" style={{ gap: 4, opacity: s.landed ? 1 : 0.6, transition: "opacity .3s" }} aria-label={s.landed ? undefined : "Executing, not on chain yet"}>
      <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
        <span className="fine row" style={{ gap: 5 }}>
          {s.landed ? <When at={s.at} /> : <><span className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} /><b>Executing…</b></>} · <Net chainId={s.chainId} />
        </span>
        {link && <Eject href={link} />}
      </div>
      {words && words.length > 0 && <WhatFor><Lines lines={words} chain={s.chainId} /></WhatFor>}
      {pay.length > 0 && (
        <div className="row" style={{ gap: "2px 12px", flexWrap: "wrap" }}>
          {pay.map((m, j) => <Money key={j} amount={m.amount} symbol={m.symbol} usd={usd(s.chainId, m)} size={words?.length ? 14 : 17} />)}
        </div>
      )}
    </div>
  );
}

/** What a send pays out, from its calls alone (the receipt says it once it lands): the chain's coin and plain token
 * transfers of coins this wallet holds; never the relay's fee. */
function paysOut(s: Sending, assets: Asset[]): Move[] {
  const sum = new Map<string, bigint>();
  for (const c of s.calls) {
    if (relayFee(s.chainId, c)) continue;
    if (c.value > 0n) sum.set("eth", (sum.get("eth") ?? 0n) + c.value);
    if (c.data.slice(0, 10).toLowerCase() === "0xa9059cbb" && c.data.length >= 138) {
      const t = c.to.toLowerCase();
      sum.set(t, (sum.get(t) ?? 0n) + BigInt("0x" + c.data.slice(74, 138)));
    }
  }
  const out: Move[] = [];
  for (const [token, v] of sum) {
    const a = assets.find(x => x.chainId === s.chainId && x.asset.toLowerCase() === (token === "eth" ? zeroAddress : token));
    const usdc = chainById(s.chainId)?.usdc?.toLowerCase();
    const sym = token === "eth" ? (chainById(s.chainId)?.native.symbol ?? "ETH") : token === usdc ? "USDC" : a?.symbol;
    const dec = token === "eth" ? 18 : token === usdc ? 6 : a?.decimals;
    if (sym && dec !== undefined) out.push({ token, symbol: sym, amount: formatUnits(v, dec) } as Move);
  }
  return out;
}

/** A row once made doesn't change (it's on chain): made once per page, however often the list is read. */
const made = new Map<string, Promise<Row>>();
function once(k: string, make: () => Promise<Row>) {
  let p = made.get(k);
  if (!p) {
    made.set(k, (p = make()));
    p.catch(() => made.delete(k));
  }
  return p;
}

const MOD_OK = keccak256(toHex("ExecutionFromModuleSuccess(address)"));
const RAN_OK = keccak256(toHex("ExecutionSuccess(bytes32,uint256)"));
/** Who paid, when the money came through Multicall3 (how a daily-limit send pays: the chain names Multicall3 as the
 * sender): the one other Safe that ran in that transaction; or whoever sent the transaction, when it called
 * Multicall3 itself; else not known (null), never a wrong name. */
async function paidBy(rpc: (m: string, p: unknown[]) => Promise<any>, safe: Address, hash: string): Promise<string | null> {
  const r = await rpc("eth_getTransactionReceipt", [hash]).catch(() => null);
  if (!r) return null;
  const ran = new Set<string>((r.logs as any[]).filter(l => (l.topics[0] === MOD_OK || l.topics[0] === RAN_OK) && l.address.toLowerCase() !== safe.toLowerCase()).map(l => l.address.toLowerCase()));
  if (ran.size === 1) return [...ran][0];
  return !ran.size && r.to?.toLowerCase() === MULTICALL3.toLowerCase() ? r.from : null;
}
const real = async (rpc: (m: string, p: unknown[]) => Promise<any>, safe: Address, hash: string, from?: string) =>
  from && from.toLowerCase() === MULTICALL3.toLowerCase() ? paidBy(rpc, safe, hash) : (from ?? null);

/** A sender made to look like this wallet (same start and end) sending dust: address poisoning, never shown. */
const lookalike = (a: string | undefined, me: string) => !!a && a.toLowerCase() !== me.toLowerCase() && a.slice(0, 6).toLowerCase() === me.slice(0, 6).toLowerCase() && a.slice(-3).toLowerCase() === me.slice(-3).toLowerCase();

/** Activity on a network where the Safe isn't made yet (nothing logs it there), from Alchemy's transfers: money in
 * (the network's coin and the main tokens only, as the chain's history shows), and, for a plain address (a watched
 * one, Austin 11-16: bearbuyer.eth showed only money in), every transaction it sent itself, in clear signing's words
 * with what it moved, as the Safe's own runs. Money in from the zero address was minted to it (a bridge): "Received". */
async function insOn(chainId: number, safe: Address): Promise<Row[]> {
  const info = chainById(chainId);
  const toks = inTokens(chainId, info?.usdc);
  const ask = (side: object, category: string[], zero: boolean) =>
    publicClient(chainId).request({
      method: "alchemy_getAssetTransfers" as any,
      params: [{ fromBlock: "0x0", toBlock: "latest", ...side, category, excludeZeroValue: zero, withMetadata: true, order: "desc", maxCount: "0x32" }] as any,
    }) as Promise<any>;
  const rpc = (method: string, params: unknown[]) => publicClient(chainId).request({ method: method as any, params: params as any });
  // an address that never sent a transaction here (a Safe not made yet, always) has no sends to list: one cheap read
  // instead of a search of the chain's history. Not known (the read failed): asked as before.
  const sends = rpc("eth_getTransactionCount", [safe, "latest"]).then((n: any) => BigInt(n) > 0n, () => true);
  const [r, sent]: any[] = await Promise.all([
    ask({ toAddress: safe }, ["external", "erc20", ...(chainId === 1 || chainId === 137 ? ["internal"] : [])], true),
    sends.then(yes => (yes ? ask({ fromAddress: safe }, ["external"], false) : { transfers: [] })),
  ]);
  const link = (h: string) => (info?.explorer ? `${info.explorer}/tx/${h}` : undefined);
  const at = (x: any) => String(x.metadata.blockTimestamp).replace(".000Z", "Z");
  const rows = new Map<string, Row>();
  // what it sent itself: one row each, made once
  const mine = ((sent?.transfers ?? []) as any[]).filter(x => x.metadata?.blockTimestamp).slice(0, SHOW);
  // the network's coin back in its own transactions (a swap to ETH): a plain address logs no SafeReceived, so moved()
  // can't see it; only Alchemy's transfers to it say it. Tokens come from moved()'s Transfer logs.
  const coinIn = new Map<string, bigint>();
  for (const x of (r?.transfers ?? []) as any[])
    if (x.category !== "erc20") {
      const h = String(x.hash).toLowerCase();
      coinIn.set(h, (coinIn.get(h) ?? 0n) + BigInt(x.rawContract?.value ?? "0x0"));
    }
  const outs = mine.map(x => {
    const hash = String(x.hash).toLowerCase();
    return once(`${chainId}:${safe}:${hash}:out`, async (): Promise<Row> => {
      const tx: any = await rpc("eth_getTransactionByHash", [hash]);
      const calls = tx?.to ? [{ to: tx.to as Address, value: BigInt(tx.value ?? "0x0"), data: (tx.input ?? "0x") as Hex }] : [];
      const w = calls.length ? intents(chainId, safe, calls, await explainCalls(chainId, safe, calls), true) : [];
      const usdc = info?.usdc?.toLowerCase();
      const token = (a: string) => (a === usdc ? Promise.resolve({ symbol: "USDC", decimals: 6 }) : rpc("alchemy_getTokenMetadata", [a]).then((m: any) => (m && typeof m.decimals === "number" ? { symbol: m.symbol || "?", decimals: m.decimals } : null)));
      const a = await moved(rpc, safe, hash, calls[0]?.value ?? 0n, info?.native.symbol ?? "ETH", token);
      const row: Row = { chainId, at: at(x), hash, link: link(hash), pay: [], get: [], words: w.length ? w : undefined };
      if (a.ok !== "ok") return { ...row, failed: true };
      const back = coinIn.get(hash) ?? 0n;
      if (back > 0n) {
        const e = a.changes.find(c => c.token === "eth");
        if (e) e.amount = String(BigInt(e.amount) + back);
        else a.changes.push({ token: "eth", symbol: info?.native.symbol ?? "ETH", decimals: 18, amount: String(back), usd: "" });
      }
      const m = moves(a);
      return { ...row, pay: m.pay, get: m.get, words: row.words ?? (!m.pay.length && !m.get.length ? [{ text: "Changed the wallet", src: "raw" as const }] : undefined) };
    });
  });
  const ours = new Set(mine.map(x => String(x.hash).toLowerCase()));
  for (const x of (r?.transfers ?? []) as any[]) {
    const tok = x.category === "erc20" ? toks[String(x.rawContract?.address).toLowerCase()] : null;
    if (x.category === "erc20" && !tok) continue;
    const v = BigInt(x.rawContract?.value ?? "0x0");
    if (v === 0n || !x.metadata?.blockTimestamp) continue;
    const hash = String(x.hash).toLowerCase();
    if (ours.has(hash)) continue; // its own transaction: that row says what came back
    const dec = tok ? tok.decimals : 18;
    // dust (under a millionth): never shown. A lookalike's dust is hidden with the rest, in Activity
    if (dec > 6 && v < 10n ** BigInt(dec - 6)) continue;
    const row: Row = rows.get(hash) ?? { chainId, at: at(x), hash, link: link(hash), pay: [], get: [], from: x.from === zeroAddress ? null : x.from };
    row.get.push({ token: tok ? String(x.rawContract.address).toLowerCase() : "eth", symbol: tok ? tok.symbol : (info?.native.symbol ?? "ETH"), amount: formatUnits(v, dec) } as Move);
    rows.set(hash, row);
  }
  const ins = [...rows.values()].slice(0, SHOW).map(row => once(`${chainId}:${safe}:${row.hash}:in`, async () => ({ ...row, from: row.from === null ? null : await real(rpc, safe, row.hash!, row.from ?? undefined) })));
  return Promise.all([...outs, ...ins]);
}

// a token's symbol and decimals never change: asked once per page, not on every refresh (a failed read is asked again)
const tokens = new Map<string, Promise<{ symbol: string; decimals: number } | null>>();

async function rowsOn(chainId: number, safe: Address): Promise<Row[]> {
  const info = chainById(chainId);
  const rpc = (method: string, params: unknown[]) => publicClient(chainId).request({ method: method as any, params: params as any });
  const usdc = info?.usdc?.toLowerCase();
  const token = (a: string) => {
    if (a === usdc) return Promise.resolve({ symbol: "USDC", decimals: 6 });
    const k = `${chainId}:${a}`;
    if (!tokens.has(k))
      tokens.set(
        k,
        rpc("alchemy_getTokenMetadata", [a])
          .then((m: any) => (m && typeof m.decimals === "number" ? { symbol: m.symbol || "?", decimals: m.decimals } : null))
          .catch(e => {
            tokens.delete(k);
            throw e;
          }),
      );
    return tokens.get(k)!;
  };
  const native = info?.native.symbol ?? "ETH";
  const link = (h: string) => (info?.explorer ? `${info.explorer}/tx/${h}` : undefined);
  // the chain as it is now: the kit asks only for the blocks since its last read
  const list = await chainHistory(rpc, chainId, safe, info?.usdc, SHOW, true);
  return Promise.all(
    list.map((t: any) => once(`${chainId}:${safe}:${t.transactionHash ?? t.txHash}:${t.txType}`, async (): Promise<Row> => {
      if (t.txType !== "MULTISIG_TRANSACTION") {
        const get = (t.transfers as any[]).map(x => {
          const sym = x.type === "ETHER_TRANSFER" ? native : x.tokenInfo.symbol;
          const dec = x.type === "ETHER_TRANSFER" ? 18 : x.tokenInfo.decimals;
          return { token: x.type === "ETHER_TRANSFER" ? "eth" : String(x.tokenAddress).toLowerCase(), symbol: sym, amount: formatUnits(BigInt(x.value), dec) };
        });
        return { chainId, at: t.executionDate, hash: String(t.txHash).toLowerCase(), link: link(t.txHash), pay: [], get, from: await real(rpc, safe, t.txHash, t.transfers[0]?.from) };
      }
      // what it ran: known when the Safe logged it (Safe L2) or was called directly; what for, in clear signing's words
      const calls = t.to ? callsOf({ to: t.to as Address, value: BigInt(t.value), data: t.data as Hex, operation: t.operation as 0 | 1 }) : [];
      // a CoW order's approval, run by the solver in the swap's own transaction: it is the swap (lib/safe/cow.ts)
      const w = isCowApproval(calls) ? [{ text: "Swap · CoW", src: "code" as const }] : intents(chainId, safe, calls, await explainCalls(chainId, safe, calls), true);
      const words = w.length ? w : undefined;
      const row: Row = { chainId, at: t.executionDate, hash: String(t.transactionHash).toLowerCase(), link: link(t.transactionHash), pay: [], get: [], words };
      if (!t.isSuccessful) return { ...row, failed: true };
      const fees: Record<string, bigint> = {};
      for (const c of calls) {
        const f = relayFee(chainId, c);
        if (f) fees[f.token] = (fees[f.token] ?? 0n) + f.amount;
      }
      const out = calls.reduce((s, c) => s + c.value, 0n);
      const m = moves(await moved(rpc, safe, t.transactionHash, out, native, token), fees);
      // nothing moved and nothing to say (a call it didn't log): it changed the wallet
      return { ...row, pay: m.pay, get: m.get, words: words ?? (!m.pay.length && !m.get.length ? [{ text: "Changed the wallet", src: "raw" as const }] : undefined) };
    })),
  );
}


function From({ a, chainId }: { a: string; chainId: number }) {
  return <Who address={a} chain={chainId} size={18} inline />;
}
