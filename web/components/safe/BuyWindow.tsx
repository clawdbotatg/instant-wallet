"use client";

import { useEffect, useRef, useState } from "react";
import { type BuyCoin, coinbaseLink } from "@/lib/buy";
import { friendly } from "@/lib/friendly";
import { leaveFor } from "@/lib/leave";
import { type SafeAccount, loadAccount } from "@/lib/safe/state";
import { BuyIcon, stageLabel } from "../bits";
import { ErrorLine } from "./WedgieButton";

/**
 * The window Buy opens (lib/buy.ts): the passkey at once, then Coinbase, with the coin and dollars picked in the wallet
 * behind it. The button shows again only when the passkey was cancelled or something failed. `?done=1` is Coinbase's way
 * back after a purchase: the window closes itself.
 */
export function BuyWindow() {
  const [pick, setPick] = useState<{ account: SafeAccount; asset: BuyCoin; dollars: number } | null>(null);
  const [home, setHome] = useState(false); // nothing to do here: the way to the wallet
  const [busy, setBusy] = useState<React.ReactNode>(null);
  const [err, setErr] = useState<string | null>(null);
  const started = useRef(false);

  async function go(p: NonNullable<typeof pick>) {
    setErr(null);
    setBusy(stageLabel("signing"));
    try {
      const url = await coinbaseLink(p.account, p.asset, p.dollars, () => setBusy("Opening Coinbase…"));
      window.opener = null; // the site we go to gets no hold on the wallet's page
      leaveFor(url);
    } catch (e: any) {
      setErr(friendly(e));
      setBusy(null);
    }
  }
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const q = new URLSearchParams(window.location.search);
    const account = loadAccount();
    if (q.has("done") || !account) {
      window.close();
      return setHome(true); // it wasn't ours to close
    }
    const p = { account, asset: q.get("asset") === "ETH" ? "ETH" as const : "USDC" as const, dollars: Math.round(Number(q.get("dollars"))) || 50 };
    setPick(p);
    // opened by the wallet's Buy: that tap was the decision. A link from elsewhere, or another site's window.open,
    // waits for a tap: reading another site's opener throws.
    let ours = false;
    try { ours = !!window.opener && window.opener.location.origin === window.location.origin; } catch {}
    if (ours) go(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="app">
      <div className="welcome">
        {home && <a className="btn btn-green wide" href="/">Open my wallet</a>}
        {pick && (
          <button className="btn btn-green wide" disabled={!!busy} onClick={() => go(pick)}>
            {busy ?? <><BuyIcon size={24} /> Buy ${pick.dollars} of {pick.asset}</>}
          </button>
        )}
        {err && <ErrorLine text={err} />}
      </div>
    </div>
  );
}
