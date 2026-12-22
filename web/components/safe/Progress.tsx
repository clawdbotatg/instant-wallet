"use client";

import { Eject, Net } from "../bits";
import { useEffect, useRef, useState } from "react";
import { type Hash, formatGwei } from "viem";
import { chainById, publicClient } from "@/lib/chains";
import { type Prepared, type Stage, requote } from "@/lib/safe/send";
import { type Pool, poolEveryMs, poolWords, readPool, watchesPool } from "@/lib/mempool";

// rough seconds to land: Ethereum's ~12 s blocks (often 2), ~2 s on the rest
const LAND_S: Record<number, number> = { 1: 20 };
const landS = (chainId: number) => LAND_S[chainId] ?? 4;

/**
 * Under the button while a send is on its way: a bar toward the chain's usual time, what's happening, the explorer
 * link once there's a hash, and when it's slow, why (not seen yet / waiting in the mempool at what tip).
 */
/** `seconds`, `waiting`: a wait that isn't a transaction of ours (a CoW order being filled): its usual time, and what to say when it's slow. */
export function Progress({ stage, chainId, hash, seconds, waiting }: { stage: Stage | string | null; chainId: number; hash?: Hash | null; seconds?: number; waiting?: string }) {
  const on = stage === "sending" || stage === "confirming";
  const [t0, setT0] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [why, setWhy] = useState<string | null>(null);
  const [pool, setPool] = useState<Pool | null>(null);
  const info = chainById(chainId);
  const expect = seconds ?? landS(chainId);
  const secs = t0 ? Math.max(0, Math.round((now - t0) / 1000)) : 0;
  const slow = secs > expect * 2;

  useEffect(() => {
    if (!on) return setT0(null);
    setT0(t => t ?? Date.now());
    const i = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(i);
  }, [on]);

  // the mempool, from the moment there's a hash (lib/mempool.ts): seen, next block or not, how long
  const watched = on && !!hash && watchesPool(chainId);
  useEffect(() => {
    if (!watched || !hash) return setPool(null);
    let live = true;
    const look = () => readPool(chainId, hash).then(p => live && p && setPool(p), () => {});
    look();
    const i = setInterval(look, poolEveryMs(chainId));
    return () => {
      live = false;
      clearInterval(i);
    };
  }, [watched, hash, chainId]);

  useEffect(() => {
    if (!on || !slow || watched) return setWhy(null);
    if (!hash) return setWhy(waiting ?? "The relay hasn't answered yet. It gives up at 60 s.");
    let live = true;
    const look = async () => {
      const pc = publicClient(chainId);
      const [tx, block] = await Promise.all([pc.getTransaction({ hash }).catch(() => null), pc.getBlock().catch(() => null)]);
      if (!live) return;
      if (!tx) return setWhy("The network hasn't seen it yet.");
      if (tx.blockNumber) return setWhy("It's in a block. Checking the result…");
      const tip = tx.maxPriorityFeePerGas ?? 0n;
      const base = block?.baseFeePerGas;
      const cap = tx.maxFeePerGas ?? tx.gasPrice ?? 0n;
      if (base && cap < base) return setWhy(`Waiting: network fees went above what it pays (${formatGwei(cap)} vs ${formatGwei(base)} gwei).`);
      setWhy(`Waiting in line for a block. Tip ${formatGwei(tip)} gwei${base ? `, base fee ${formatGwei(base)} gwei` : ""}.`);
    };
    look();
    const i = setInterval(look, 6000);
    return () => {
      live = false;
      clearInterval(i);
    };
  }, [on, slow, watched, hash, chainId]);

  if (!on) return null;
  // fills toward 90% over the usual time, then creeps
  const p = Math.min(0.97, 0.9 * (1 - Math.exp((-2.3 * secs) / expect)) + (secs > expect ? 0.07 * (1 - Math.exp(-(secs - expect) / (expect * 4))) : 0));
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="progress">
        <div style={{ width: `${Math.max(3, p * 100)}%`, transitionDuration: "500ms" }} />
      </div>
      <p className="fine" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span className="grow">{stage === "sending" ? <>The relay is executing it on <Net chainId={chainId} />…</> : <>Waiting for <Net chainId={chainId} /> (~{expect} s)</>}</span>
        <span>{secs} s</span>
        {hash && info?.explorer && <Eject href={`${info.explorer}/tx/${hash}`} />}
      </p>
      {pool ? <p className="fine">{poolWords(chainId, pool, now)}</p> : why && <p className="fine">{why}</p>}
    </div>
  );
}

/** A prepared tx's stages, for <Progress>: `watch(p)` before finishOwners(p), `end()` when it's over. */
export function useSendProgress() {
  const [s, set] = useState<{ stage: Stage | null; hash?: Hash }>({ stage: null });
  return {
    ...s,
    watch: (p: { opts: { onStage?: (s: Stage, hash?: Hash) => void } }) => {
      p.opts.onStage = (stage, h) => set(x => ({ stage, hash: h ?? x.hash }));
    },
    end: () => set({ stage: null }),
  };
}

/**
 * The fee follows gas while a prepared tx waits for its Sign (EXPECTATIONS #6): every 15 s, the same calls and number
 * with the fee as it is now; never once signing has started.
 */
export function useRequote(p: Prepared | null | undefined, put: (p: Prepared) => void, busy: boolean) {
  const now = useRef({ p, put, busy });
  now.current = { p, put, busy };
  const on = !!p && !busy;
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => {
      const was = now.current.p;
      if (document.hidden || !was) return;
      requote(was)
        .then(q => q !== was && now.current.p === was && !now.current.busy && now.current.put(q))
        .catch(() => {});
    }, 15_000);
    return () => clearInterval(t);
  }, [on]);
}

/**
 * A wait we only know the usual length of (a bridge): a bar toward that time and the time so far. It starts when it
 * first shows. Take it away when the wait ends.
 */
export function TimeBar({ seconds, label }: { seconds: number; label: string }) {
  const [t0] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, []);
  const expect = Math.max(5, seconds);
  const secs = Math.max(0, Math.round((now - t0) / 1000));
  // the same curve as Progress: toward 90% over the usual time, then it creeps
  const p = Math.min(0.97, 0.9 * (1 - Math.exp((-2.3 * secs) / expect)) + (secs > expect ? 0.07 * (1 - Math.exp(-(secs - expect) / (expect * 4))) : 0));
  const clock = secs < 60 ? `${secs} s` : `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  return (
    <div className="stack" style={{ gap: 6, alignSelf: "stretch" }}>
      <div className="progress">
        <div style={{ width: `${Math.max(3, p * 100)}%`, transitionDuration: "1000ms" }} />
      </div>
      <p className="fine" style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        <span>{label}</span>
        <span>{clock}</span>
      </p>
    </div>
  );
}
