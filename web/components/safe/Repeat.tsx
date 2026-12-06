"use client";

import { useEffect, useState } from "react";
import { zeroAddress } from "viem";
import { feeText } from "@/lib/format";
import { chainById, nativeSymbol } from "@/lib/chains";
import { repeatCalls } from "@/lib/safe/repeat";
import { type Prepared, Shared, finishOwners, ownerSigners, prepareOwners, signerLabel, usesWedgie } from "@/lib/safe/send";
import { type ChainState, type SafeAccount, readChain } from "@/lib/safe/state";
import { Wedgie, wedgieSupported } from "@/lib/safe/wedgie";
import type { Asset } from "@/lib/types";
import { Net, TimedBar, Words, stageLabel } from "../bits";
import { friendly } from "@/lib/friendly";
import { ErrorLine } from "./WedgieButton";

/**
 * One network's standing orders, on or off (settings; lib/safe/repeat.ts says what it changes). The Daily app
 * needs it on. Same two taps as the daily limit: the first gets it ready (the wedgie connects, fee, nonce), Sign
 * signs, then a bar until the chain shows it.
 */
export function ChainRepeat({ account, st, assets, onRefresh, onPoll, toast }: { account: SafeAccount; st: ChainState; assets: Asset[]; onRefresh: () => void; onPoll: () => void; toast: (m: string) => void }) {
  const chainId = st.chainId;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState<{ p: Prepared; on: boolean; close: () => Promise<void> } | null>(null);
  const [wait, setWait] = useState<{ ms: number; on: boolean } | null>(null);

  // sent: refresh until the chain read shows it
  const settled = !!wait && st.repeat === wait.on;
  useEffect(() => {
    if (!wait || busy) return;
    if (settled) {
      setWait(null);
      toast("Done");
      onRefresh();
      return;
    }
    const since = Date.now();
    const t = setInterval(() => (Date.now() - since > wait.ms + 45_000 ? setWait(null) : onPoll()), 2_000);
    return () => clearInterval(t);
  }, [wait, settled, busy, onRefresh, onPoll, toast]);

  const usdcAddr = chainById(chainId)?.usdc?.toLowerCase();
  const haveUsdc = assets.some(a => a.chainId === chainId && a.asset.toLowerCase() === usdcAddr && BigInt(a.balance) >= (chainId === 1 ? 10_000_000n : 1_000_000n));
  const haveEth = assets.some(a => a.chainId === chainId && a.asset === zeroAddress && BigInt(a.balance) > 0n);

  async function start(on: boolean) {
    setBusy(true);
    setError(null);
    let w: Wedgie | null = null;
    try {
      const fresh = await readChain(chainId, account); // a tx built for an old threshold fails on chain
      const signers = ownerSigners(fresh, account);
      // the wedgie connects now, while this is still the tap (a port prompt needs one)
      w = usesWedgie(account, fresh, signers) && wedgieSupported() ? await Wedgie.connect() : null;
      const p = await prepareOwners({ account, state: fresh, calls: repeatCalls(chainId, account.address, on), signers, feeToken: haveUsdc || !haveEth ? "usdc" : "eth", setup: true, wedgie: w, label: on ? "Turn on standing orders" : "Turn off standing orders" });
      const ww = w;
      setReady({ p, on, close: async () => ww?.close() });
    } catch (e: any) {
      await w?.close();
      setError(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  async function sign() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    const ms = 2 * (chainById(chainId)?.chain.blockTime ?? 2_000) + 5_000;
    ready.p.opts.onStage = s => s === "sending" && setWait({ ms, on: ready.on });
    try {
      await finishOwners(ready.p);
      setReady(null);
      onRefresh();
    } catch (e: any) {
      setWait(null);
      // its page has the sheet now (Shared), or it failed: the wedgie's port is closed below, so start again
      setReady(null);
      if (!(e instanceof Shared)) setError(friendly(e));
    } finally {
      await ready.close();
      setBusy(false);
    }
  }

  const fee = ready && feeText(ready.p.fee, ready.p.opts.feeToken, nativeSymbol(chainId));
  return (
    <>
      {wait ? (
        <div className="stack" style={{ gap: 6 }}>
          <p className="fine">{busy ? stageLabel("sending") : <>Waiting for <Net chainId={chainId} />…</>}</p>
          <TimedBar ms={wait.ms} />
        </div>
      ) : ready ? (
        <div className="stack" style={{ gap: 8 }}>
          <b>{ready.on ? "Turn on standing orders" : "Turn off standing orders"}</b>
          <p className="fine">
            {ready.on
              ? "The wallet gets a new fallback handler. CoW Protocol's ComposableCoW then answers for this wallet's CoW orders: a standing order (a daily buy, a stop loss) fills with no signature then."
              : "The wallet goes back to its first fallback handler. A standing order can't fill any more."}
          </p>
          {/* the same Fee and Signed by rows as Send and Swap */}
          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", gap: 12 }}>
              <span>Fee</span>
              <span>{fee}</span>
            </div>
            <div className="row" style={{ justifyContent: "space-between", gap: 12 }}>
              <span>Signed by</span>
              <span><Words text={signerLabel(account, ready.p.opts.state, ready.p.opts.signers)} /></span>
            </div>
          </div>
          <button className="btn btn-green wide" onClick={sign} disabled={busy}>
            {busy ? stageLabel("signing") : "Sign"}
          </button>
          <button
            className="btn wide"
            disabled={busy}
            onClick={async () => {
              await ready.close();
              setReady(null);
            }}
          >
            Cancel
          </button>
        </div>
      ) : (
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <p>
            Standing orders: <b>{st.repeat ? "On" : "Off"}</b>
          </p>
          <button className="btn btn-sm" onClick={() => start(!st.repeat)} disabled={busy}>
            {busy ? stageLabel("quote") : st.repeat ? "Turn off" : "Turn on"}
          </button>
        </div>
      )}
      {error && <ErrorLine text={error} />}
    </>
  );
}
