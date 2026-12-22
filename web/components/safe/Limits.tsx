"use client";

import { useEffect, useRef, useState } from "react";
import { formatUnits, parseUnits, zeroAddress } from "viem";
import { amount as fmtAmount, usd } from "@/lib/format";
import { chainById, ETH, nativeSymbol } from "@/lib/chains";
import { FEE_ALLOWANCE } from "@/lib/safe/config";
import { setBudgetCalls } from "@/lib/safe/core";
import { type Prepared, Shared, feeApartCalls, finishOwners, ownerSigners, prepareOwners, signerLabel, usesWedgie } from "@/lib/safe/send";
import { type ChainState, type SafeAccount, readChain } from "@/lib/safe/state";
import { Wedgie, wedgieSupported } from "@/lib/safe/wedgie";
import type { Asset } from "@/lib/types";
import { AmountBox, Net, TimedBar, Words, stageLabel, openFocus, Fee } from "../bits";
import { friendly } from "@/lib/friendly";
import { ErrorLine } from "./WedgieButton";
import { useRequote } from "./Progress";
import { WhatItDoes } from "./WhatItDoes";
import { callsOf } from "@/lib/safe/describe";


/**
 * One network's daily limit editor (settings, opened by the pencil on the limit line). Same two taps as everywhere: Save gets it ready (the wedgie connects, fee, nonce), Yes signs
 * (Face ID has to start straight from a tap), then a bar until the chain shows it.
 */
export function ChainLimit({ account, st, assets, onRefresh, onPoll, toast, onClose }: { account: SafeAccount; st: ChainState; assets: Asset[]; onRefresh: () => void; onPoll: () => void; toast: (m: string) => void; onClose: () => void }) {
  const b = st.budget!;
  const chainId = st.chainId;
  const coin = nativeSymbol(chainId);
  const coinUsd = assets.find(a => a.chainId === chainId && a.asset === ETH)?.price ?? null; // the coin's price, for dollars beside it
  const inUsd = (wei: bigint) => (coinUsd ? ` (${usd(Number(formatUnits(wei, 18)) * coinUsd)})` : "");
  const [usdcIn, setUsdcIn] = useState(formatUnits(b.usdcMax, 6));
  const [ethIn, setEthIn] = useState(formatUnits(b.ethMax, 18));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState<{ p: Prepared; usdc: bigint; eth: bigint; close: () => Promise<void> } | null>(null);
  const [wait, setWait] = useState<{ ms: number; usdc: bigint; eth: bigint } | null>(null);

  useRequote(ready?.p, p => setReady(r => r && { ...r, p }), busy);
  // pulled down with a Sign waiting: let the wedgie go (its port stays taken otherwise)
  const open = useRef(ready);
  open.current = busy ? null : ready;
  useEffect(() => () => void open.current?.close(), []);

  // sent: refresh until the chain read shows the new limit
  const settled = !!wait && b.usdcMax === wait.usdc && b.ethMax === wait.eth;
  useEffect(() => {
    if (!wait || busy) return;
    if (settled) {
      setWait(null);
      toast("Done");
      onRefresh();
      onClose();
      return;
    }
    const since = Date.now();
    // the keys only (onPoll): onRefresh re-reads all of Activity on every chain
    const t = setInterval(() => (Date.now() - since > wait.ms + 45_000 ? setWait(null) : onPoll()), 2_000);
    return () => clearInterval(t);
  }, [wait, settled, busy, onRefresh, onPoll, toast, onClose]);

  const usdcAddr = chainById(chainId)?.usdc?.toLowerCase();
  const haveUsdc = assets.some(a => a.chainId === chainId && a.asset.toLowerCase() === usdcAddr && BigInt(a.balance) >= (chainId === 1 ? 10_000_000n : 1_000_000n));
  const haveEth = assets.some(a => a.chainId === chainId && a.asset === zeroAddress && BigInt(a.balance) > 0n);

  async function save() {
    setBusy(true);
    setError(null);
    let w: Wedgie | null = null;
    try {
      const usdc = parseUnits(usdcIn, 6);
      const eth = parseUnits(ethIn, 18);
      const fresh = await readChain(chainId, account); // a tx built for an old threshold fails on chain
      if (!fresh.budget) throw new Error("Still loading");
      const signers = ownerSigners(fresh, account);
      // the wedgie connects now, while this is still the tap (a port prompt needs one)
      w = usesWedgie(account, fresh, signers) && wedgieSupported() ? await Wedgie.connect() : null;
      const now = BigInt(Math.floor(Date.now() / 1000));
      const u = chainById(chainId)?.usdc;
      // the fee rule is set once (with the budget): re-send it only on a wallet from before it existed
      const feeApart = fresh.budget.feeUsdc === null && u ? await feeApartCalls(chainId, account.address, u, FEE_ALLOWANCE[chainId] ?? 1_000_000n, now) : [];
      const calls = [...setBudgetCalls(account.address, { usdc, eth }, now), ...feeApart];
      const p = await prepareOwners({ account, state: fresh, calls, signers, feeToken: haveUsdc || !haveEth ? "usdc" : "eth", setup: true, wedgie: w, label: "Change the daily limit" });
      const ww = w;
      setReady({ p, usdc, eth, close: async () => ww?.close() });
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
    ready.p.opts.onStage = s => (s === "sending" || s === "confirming") && setWait({ ms, usdc: ready.usdc, eth: ready.eth });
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

  const fee = ready && <Fee fee={ready.p.fee} token={ready.p.opts.feeToken} coin={coin} />;
  return (
    <>
      {wait ? (
        <div className="stack" style={{ gap: 6 }}>
          <p className="fine">{busy ? stageLabel("sending") : <>Waiting for <Net chainId={chainId} />…</>}</p>
          <TimedBar ms={wait.ms} />
        </div>
      ) : ready ? (
        <div className="stack" style={{ gap: 8 }}>
          <b>
            New daily limit: {fmtAmount(formatUnits(ready.usdc, 6))} USDC + {fmtAmount(formatUnits(ready.eth, 18))} {coin}
            {inUsd(ready.eth)}
          </b>
          <div className="recess" style={{ fontSize: 15 }}>
            <WhatItDoes chainId={chainId} safe={account.address} calls={callsOf(ready.p.t)} signs={ready.p.t} />
          </div>
          {/* the same Fee and Signed by rows as Send and Swap */}
          <div className="card">
            <div className="line">
              <span>Fee</span>
              <span>{fee}</span>
            </div>
            <div className="line">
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
        <>
          <AmountBox autoFocus={openFocus} value={usdcIn} onChange={setUsdcIn} symbol="USDC" decimals={6} price={1} right="USDC a day" />
          <AmountBox value={ethIn} onChange={setEthIn} symbol={coin} decimals={18} price={coinUsd} right={`${coin} a day`} />
          <button className="btn btn-green wide" onClick={save} disabled={busy || !usdcIn || !ethIn}>
            {busy ? stageLabel("quote") : "Save"}
          </button>
          <button className="btn wide" onClick={onClose} disabled={busy}>
            Cancel
          </button>
        </>
      )}
      {error && <ErrorLine text={error} />}
    </>
  );
}
