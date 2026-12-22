"use client";

import { useEffect, useRef, useState } from "react";
import { callsOf, relayFee } from "@/lib/safe/describe";
import { type FeeToken, type Prepared, Shared, finishOwners, own, ownerSigners, prepareOwners } from "@/lib/safe/send";
import { passkeySign } from "@/lib/safe/sign";
import { executeWaiting } from "@/lib/safe/execute";
import {
  type Waiting,
  deleteHash,
  dropTx,
  forgetLocal,
  checkSigs,
  openTx,
  safeAppTxLink,
  readWaiting,
  txLink,
  headline,
} from "@/lib/safe/share";
import { type ChainState, type SafeAccount, hasPasskey } from "@/lib/safe/state";
import { ErrorLine } from "./WedgieButton";
import { friendly } from "@/lib/friendly";
import { Net, CopyLink, Eject, RemoveX, Words, stageLabel } from "../bits";
import { WhatItDoes } from "./WhatItDoes";
import { Progress, useSendProgress } from "./Progress";

/** Home: transactions waiting for signatures, on every network where this wallet needs more than one. */
export function WaitingCards({
  account,
  states,
  feeTokenOn,
  can = true,
  onCount,
}: {
  account: SafeAccount;
  states: ChainState[];
  feeTokenOn: (chainId: number) => FeeToken;
  can?: boolean; // this browser holds one of the wallet's signers (lib/safe/send.ts canSign): else no Reject, no ✕
  onCount?: (n: number) => void; // how many wait: Home's card gives way to them
}) {
  const [list, setList] = useState<{ w: Waiting; need: number; next: bigint }[]>([]);
  useEffect(() => onCount?.(list.length), [list.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [removing, setRemoving] = useState<string | null>(null);
  // Reject: a transaction of just the fee, at the same number, so the waiting one can never run (wedgie.dev's Reject).
  // Two taps: get it ready, then sign (Face ID must start straight from a tap).
  const [rejecting, setRejecting] = useState<{ hash: string; ready?: Prepared } | null>(null);
  const signing = useRef(false);
  const bar = useSendProgress();
  const reject = async (w: Waiting) => {
    const st = states.find(s => s.chainId === w.chainId);
    if (!st) return;
    setError(null);
    if (rejecting?.hash !== w.hash || !rejecting.ready) {
      setRejecting({ hash: w.hash });
      try {
        const ready = await prepareOwners({ account, state: st, calls: [], signers: ownerSigners(st, account), feeToken: feeTokenOn(w.chainId), label: `Reject: ${w.label ?? "transaction"}`, nonce: w.tx.nonce });
        setRejecting({ hash: w.hash, ready });
      } catch (e: any) {
        setRejecting(null);
        setError(friendly(e));
      }
      return;
    }
    if (signing.current) return; // a second tap while Face ID is up must not sign and post it twice
    signing.current = true;
    try {
      bar.watch(rejecting.ready);
      await finishOwners(rejecting.ready);
      setList(l => l.filter(x => !(x.w.chainId === w.chainId && x.w.tx.nonce === w.tx.nonce)));
    } catch (e: any) {
      // signed here; its page is open for the other signers
      if (!(e instanceof Shared)) setError(friendly(e));
    } finally {
      bar.end();
      signing.current = false;
      setRejecting(null);
    }
  };
  // Execute, right here: the same thing the tx's own page does (lib/safe/execute.ts). It used to only open that page.
  const [executing, setExecuting] = useState<string | null>(null);
  const [exec, setExec] = useState<{ stage: "sending" | "confirming"; hash?: `0x${string}` } | null>(null);
  const execute = async (w: Waiting, need: number) => {
    if (signing.current) return; // a second tap must not execute it twice
    const st = states.find(s => s.chainId === w.chainId);
    signing.current = true;
    setExecuting(w.hash);
    setError(null);
    try {
      const sigs = await checkSigs(w);
      if (sigs.length < need || !st) return openTx(w); // a signature didn't check out: its page says which
      await executeWaiting(w, sigs, st.hasWedgie || st.friends.length > 0, (stage, hash) => setExec(x => ({ stage, hash: hash ?? x?.hash })));
      setList(l => l.filter(x => !(x.w.chainId === w.chainId && x.w.tx.nonce === w.tx.nonce)));
    } catch (e: any) {
      setError(friendly(e));
    } finally {
      signing.current = false;
      setExecuting(null);
      setExec(null);
    }
  };
  const isReject = (w: Waiting) => {
    const cs = callsOf(w.tx);
    return cs.length > 0 && cs.every(c => relayFee(w.chainId, c));
  };
  const [error, setError] = useState<string | null>(null);
  // Remove: this phone's Face ID signs Safe's delete message (it's an owner on every wallet it opens)
  const remove = async (w: Waiting) => {
    setRemoving(w.hash);
    setError(null);
    try {
      if (!w.sigs.length) forgetLocal(w); // in this browser only: nothing to sign
      else await dropTx(w, await passkeySign(account.credentialId, account.burnerSigner, deleteHash(w)));
      setList((l) => l.filter((x) => x.w.hash !== w.hash));
    } catch (e: any) {
      setError(friendly(e));
    } finally {
      setRemoving(null);
    }
  };
  const multi = states.filter((s) => s.deployed && s.threshold > 1);
  const key = `${account.address}|${multi.map((s) => `${s.chainId}:${s.nonce}`).join()}`;
  useEffect(() => {
    let live = true;
    const load = () =>
      Promise.all(
        multi.map((s) =>
          readWaiting(s.chainId, account.address, s.nonce, { svc: false })
            .then((ws) => ws.map((w) => ({ w, need: s.threshold, next: s.nonce })))
            .catch(() => []),
        ),
      )
        .then((r) => live && setList(r.flat()))
        .catch(() => {});
    load();
    // one made or signed on another device: here within seconds (Austin 11-12: this was every 5 minutes). Our own
    // queue only (svc: false), so it costs Safe's quota nothing. And at once when the tab comes back.
    const t = setInterval(() => document.hidden || load(), 10_000);
    const back = () => document.hidden || load();
    document.addEventListener("visibilitychange", back);
    // removed on its own page (TxPage): gone here too, no wait for the next load
    const dropped = (e: Event) => setList(l => l.filter(x => x.w.hash.toLowerCase() !== (e as CustomEvent<string>).detail));
    window.addEventListener("iw:txdropped", dropped);
    // one just made or signed (shareTx): on the card at once, no wait for the next load
    const shared = (e: Event) => {
      const w = (e as CustomEvent<Waiting>).detail;
      const s = multi.find(x => x.chainId === w.chainId);
      if (!s || w.safe.toLowerCase() !== account.address.toLowerCase() || w.tx.nonce < s.nonce) return;
      setList(l =>
        l.some(x => x.w.hash.toLowerCase() === w.hash.toLowerCase())
          ? l.map(x => (x.w.hash.toLowerCase() === w.hash.toLowerCase() ? { ...x, w: { ...x.w, sigs: [...x.w.sigs, ...w.sigs.filter(n => !x.w.sigs.some(o => o.owner.toLowerCase() === n.owner.toLowerCase()))] } } : x))
          : [...l, { w, need: s.threshold, next: s.nonce }],
      );
    };
    window.addEventListener("iw:txshared", shared);
    return () => {
      window.removeEventListener("iw:txshared", shared);
      live = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("iw:txdropped", dropped);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!list.length) return null;
  // in the order they run: per network, by number
  const sorted = [...list].sort((a, b) => a.w.chainId - b.w.chainId || (a.w.tx.nonce < b.w.tx.nonce ? -1 : a.w.tx.nonce > b.w.tx.nonce ? 1 : 0));
  // one Execute: the wallet runs them in order, so only the first in line can go; the rest say they're next
  const canRun = ({ w, need, next }: (typeof list)[number]) => w.sigs.length >= need && w.tx.nonce === next;
  const lead = list.find(canRun)?.w.hash;
  return (
    <div className="card stack" style={{ gap: 10 }}>
      <b>{lead ? "Ready" : "Waiting for signatures"}</b>
      {sorted.map(({ w, need, next }) => {
        const enough = w.sigs.length >= need;
        const behind = enough && w.tx.nonce > next;
        // is there anything left for this device to sign? Its own key, then its wedgie. If not, the button is white and
        // says Signed: the others sign next (the copy link beside it is how they get it)
        const st = states.find(x => x.chainId === w.chainId);
        const has = (o: string) => w.sigs.some(x => x.owner.toLowerCase() === o.toLowerCase());
        const mineLeft = !st || !has(own(account, st) ?? account.burnerSigner) || (st.hasWedgie && (!st.wedgie || !has(st.wedgie)));
        // nothing to reject: it is a Reject, or one is already waiting at its number
        const rejectable = !isReject(w) && !list.some(x => x.w.chainId === w.chainId && x.w.tx.nonce === w.tx.nonce && isReject(x.w));
        const r = rejecting?.hash === w.hash ? rejecting : null;
        const app = safeAppTxLink(w.chainId, w.safe, w.hash);
        return (
          <div key={w.hash} className="stack" style={{ gap: 8 }}>
            <div className="recess stack" style={{ gap: 6 }}>
              <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                <span className="fine">
                  <Words text={headline(w)} chain={w.chainId} /> · <Net chainId={w.chainId} />
                </span>
                <span className="row" style={{ gap: 6 }}>
                  {app && (
                    <Eject href={app} title="Open in Safe{Wallet}">
                      Safe
                    </Eject>
                  )}
                  <CopyLink link={txLink(w)} />
                </span>
              </div>
              <WhatItDoes chainId={w.chainId} safe={w.safe} calls={callsOf(w.tx)} tx={w.tx} />
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              {/* Safe's delete message is signed by this phone's passkey: only where it is a signer (one never signed is only in this browser) */}
              {can && (!w.sigs.length || (hasPasskey(account) && !!st && own(account, st) === account.burnerSigner)) && <RemoveX disabled={!!removing} busy={removing === w.hash} onClick={() => remove(w)} />}
              {rejectable && can && (
                <button className="btn btn-sm" style={{ flex: "none" }} disabled={!!rejecting && !r?.ready} onClick={() => reject(w)}>
                  {r ? (r.ready ? "Sign to reject" : stageLabel("quote")) : "Reject"}
                </button>
              )}
              <a
                href={txLink(w).replace(location.origin, "")}
                className={`btn btn-sm ${(!enough && mineLeft) || w.hash === lead ? "btn-green" : ""}`}
                style={{ flex: 1, minWidth: 0 }}
                onClick={(e) => {
                  e.preventDefault();
                  if (enough && !behind) execute(w, need);
                  else openTx(w);
                }}
              >
                {executing === w.hash ? stageLabel("sending") : behind ? `Go to #${next} first` : enough ? "Execute" : `${mineLeft ? "Sign" : "Signed"} · ${w.sigs.length} of ${need}`}
              </a>
            </div>
            {r && <Progress stage={bar.stage} chainId={w.chainId} hash={bar.hash} />}
            {executing === w.hash && exec && <Progress stage={exec.stage} chainId={w.chainId} hash={exec.hash} />}
          </div>
        );
      })}
      {error && <ErrorLine text={error} />}
    </div>
  );
}
