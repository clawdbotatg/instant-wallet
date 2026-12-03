"use client";

import { useEffect, useState } from "react";
import { assertChallenge, bio } from "@/lib/passkey";
import { onrampChallenge } from "@/lib/onramp";
import type { SafeAccount } from "@/lib/safe/state";
import { Net, ReceiveIcon, TokenIcon, stageLabel } from "../bits";

/**
 * Buy USDC or ETH on Base with a card (or Apple Pay, in Safari), straight into this wallet: Coinbase Pay, through /api/onramp.
 * Face ID signs the request (the server only mints a link for the wallet's own passkey), then a second tap opens
 * Coinbase: a fresh tap, so Safari doesn't block the new tab. "Send in crypto" opens Receive (the address QR).
 */
export function Deposit({ account, onReceive }: { account: SafeAccount; onReceive: () => void }) {
  const [asset, setAsset] = useState<"USDC" | "ETH">("USDC");
  const [busy, setBusy] = useState<string | null>(null);
  const [ready, setReady] = useState<{ asset: string; url: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Coinbase shows Apple Pay only where the browser has it (Safari). Elsewhere the button says card only.
  const [applePay, setApplePay] = useState(false);
  useEffect(() => {
    try {
      setApplePay(!!(window as any).ApplePaySession?.canMakePayments());
    } catch {}
  }, []);
  async function go(asset: "USDC" | "ETH") {
    setErr(null);
    setReady(null);
    setBusy(asset);
    try {
      const ts = Math.floor(Date.now() / 1000);
      const a = await assertChallenge(account.credentialId, onrampChallenge(account.address, asset, ts));
      const hex = (u: Uint8Array) => "0x" + Array.from(u, b => b.toString(16).padStart(2, "0")).join("");
      const j = await fetch("/api/onramp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          address: account.address,
          asset,
          ts,
          qx: account.qx,
          qy: account.qy,
          pq: account.pq,
          r: a.r,
          s: a.s,
          authenticatorData: hex(a.authenticatorData),
          clientDataJSON: new TextDecoder().decode(a.clientDataJSON),
        }),
      }).then(r => r.json());
      if (!j.url) throw new Error(j.error || "Coinbase didn't answer");
      setReady({ asset, url: j.url });
    } catch (e: any) {
      setErr(e.name === "NotAllowedError" ? "Cancelled." : e.message);
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="stack">
      <h2>Deposit</h2>
      <div className="row">
        {(["USDC", "ETH"] as const).map(a => (
          <button key={a} className={`pill${asset === a ? " on" : ""}`} disabled={!!busy} onClick={() => (setAsset(a), setReady(null))}>
            <TokenIcon symbol={a} asset={a === "ETH" ? "0x0000000000000000000000000000000000000000" : "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"} chainId={8453} size={20} />
            {a}
          </button>
        ))}
      </div>
      <p className="fine">Lands on <Net chainId={8453} />.</p>
      {ready ? (
        <a className="btn btn-green wide" href={ready.url} target="_blank" rel="noopener noreferrer" onClick={() => setReady(null)}>
          Continue to Coinbase ({ready.asset})
        </a>
      ) : (
        <button className="btn btn-green wide" disabled={!!busy} onClick={() => go(asset)}>
          {busy ? stageLabel("signing") : applePay ? "Coinbase · Apple Pay, card" : "Coinbase · card"}
        </button>
      )}
      {!ready && (
        <button className="btn btn-dark wide" disabled={!!busy} onClick={onReceive}>
          <ReceiveIcon size={24} />
          Send in crypto
        </button>
      )}
      {err && <span className="err">{err}</span>}
    </div>
  );
}
