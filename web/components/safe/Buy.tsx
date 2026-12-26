"use client";

import { useState } from "react";
import { coinbaseLink, openBuyWindow } from "@/lib/buy";
import { friendly } from "@/lib/friendly";
import { leaveFor } from "@/lib/leave";
import type { SafeAccount } from "@/lib/safe/state";
import { BuyIcon, Net, ReceiveIcon, TokenIcon, stageLabel } from "../bits";
import { ErrorLine } from "./WedgieButton";

const AMOUNTS = [20, 50, 100, 500];

/**
 * Buy USDC or ETH on Base with dollars (card, Apple Pay, a bank), straight into this wallet: Coinbase, through
 * /api/onramp, in a window of its own (lib/buy.ts). The coin and the dollars are picked here and go along, so after Face ID (the server only mints a link
 * for the wallet's own passkey) it opens on Coinbase's own confirm page. Nothing is asked twice. For someone who
 * came here with crypto already, "Send in crypto instead" opens Receive (the address QR).
 */
export function Buy({ account, onReceive, onOpened }: { account: SafeAccount; onReceive: () => void; onOpened: () => void }) {
  const [asset, setAsset] = useState<"USDC" | "ETH">("USDC");
  const [dollars, setDollars] = useState(50);
  const [busy, setBusy] = useState<React.ReactNode>(null); // the button's words while it works
  const [err, setErr] = useState<string | null>(null);
  async function go() {
    setErr(null);
    if (openBuyWindow(asset, dollars)) return onOpened(); // Home is behind it, and shows the money when it lands
    setBusy(stageLabel("signing"));
    try {
      leaveFor(await coinbaseLink(account, asset, dollars, () => setBusy("Opening Coinbase…")));
      setTimeout(() => setBusy(null), 5000); // still here: the app opened it over the wallet
    } catch (e: any) {
      setErr(friendly(e));
      setBusy(null);
    }
  }
  return (
    <div className="stack">
      <h2>Buy</h2>
      <div className="row">
        {(["USDC", "ETH"] as const).map(a => (
          <button key={a} className={`pill${asset === a ? " on" : ""}`} disabled={!!busy} onClick={() => setAsset(a)}>
            <TokenIcon symbol={a} asset={a === "ETH" ? "0x0000000000000000000000000000000000000000" : "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"} chainId={8453} size={20} />
            {a}
          </button>
        ))}
      </div>
      <div className="row">
        {AMOUNTS.map(n => (
          <button key={n} className={`pill${dollars === n ? " on" : ""}`} disabled={!!busy} onClick={() => setDollars(n)}>
            ${n}
          </button>
        ))}
      </div>
      <button className="btn btn-green wide" disabled={!!busy} onClick={go}>
        {busy ?? <><BuyIcon size={24} /> Buy ${dollars} of {asset}</>}
      </button>
      <button className="btn btn-dark wide" disabled={!!busy} onClick={onReceive}>
        <ReceiveIcon size={24} /> Send in crypto instead
      </button>
      <p className="fine">With Coinbase. Lands on <Net chainId={8453} />.</p>
      {err && <ErrorLine text={err} />}
    </div>
  );
}
