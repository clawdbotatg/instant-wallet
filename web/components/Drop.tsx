"use client";

/* eslint-disable @next/next/no-img-element */
import { ethUsd } from "@/lib/price";
import { useEffect, useState } from "react";
import { formatUnits } from "viem";
import { type DropInfo, clearStash, dropAmount, dropSig, normCode, stashCode, stashedCode } from "@/lib/dropClient";
import { usd } from "@/lib/format";
import { type SafeAccount, loadAccount, saveAccount } from "@/lib/safe/state";
import { Money, Net, TimedBar } from "./bits";
import { ErrorLine } from "./safe/WedgieButton";
import { SafeWelcome } from "./safe/SafeWelcome";
import { friendly } from "@/lib/friendly";
import { bio } from "@/lib/passkey";


/** /d#CODE: a drop (lib/dropClient.ts). Make a wallet if this phone has none: the claim then starts by itself. */
export function Drop() {
  const [code, setCode] = useState<string | null | undefined>(undefined);
  const [typed, setTyped] = useState("");
  const [tries, setTry] = useState(0);
  const [info, setInfo] = useState<DropInfo | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [acct, setAccount] = useState<SafeAccount | null | undefined>(undefined);
  const account = acct;
  const [price, setPrice] = useState(0);
  const [busy, setBusy] = useState<"sign" | "send" | null>(null);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let raw = window.location.hash.slice(1);
    try {
      raw = decodeURIComponent(raw);
    } catch {} // /d#%: as typed
    let c = normCode(raw);
    if (c.length >= 4) stashCode(c);
    else c = stashedCode() ?? "";
    // a card's code is its money: out of the address bar, a screenshot or a synced tab
    if (window.location.hash) history.replaceState(null, "", window.location.pathname);
    setCode(c || null);
    setAccount(loadAccount());
    ethUsd().then(setPrice);
  }, []);

  useEffect(() => {
    if (!code) return;
    setInfo(null);
    setMissing(null);
    let live = true; // a slow answer for the last code never lands on this one
    fetch(`/api/drop?code=${code}${account ? `&wallet=${account.address}` : ""}`)
      .then(async r => {
        const j = await r.json();
        if (!live) return;
        if (!r.ok) {
          if (r.status === 404) clearStash(); // no such code. Anything else (too many, our server) may pass
          setMissing(j.error || "That code didn't work.");
        } else {
          setInfo(j);
          if (j.closed) clearStash();
        }
      })
      .catch(() => live && setMissing("Couldn't reach Instant Wallet. Check your connection."));
    return () => {
      live = false;
    };
  }, [code, account, tries]);

  if (code === undefined || account === undefined) return null;

  const enter = (
    <form
      className="stack"
      onSubmit={e => {
        e.preventDefault();
        const c = normCode(typed);
        if (c.length < 4) return;
        stashCode(c);
        setCode(c);
        setTry(n => n + 1); // the same code again is asked again
      }}
    >
      <input autoFocus className="mono center" placeholder="Your code" value={typed} onChange={e => setTyped(e.target.value)} autoCapitalize="characters" autoCorrect="off" spellCheck={false} />
      <button className="btn btn-green wide" disabled={normCode(typed).length < 4}>Go</button>
    </form>
  );

  if (!code || missing)
    return (
      <div className="app">
        <div className="welcome">
          <h1>Have a code?</h1>
          {missing && <p className="err">{missing}</p>}
          {enter}
          <a className="btn btn-dark wide" href="/">Open Instant Wallet</a>
        </div>
      </div>
    );

  const tokens = info ? Number(formatUnits(BigInt(info.amount), info.decimals)) : 0;
  const dollars = info ? (info.token === "usdc" || info.usd ? tokens : price ? tokens * price : null) : null; // null: no price, the coin amount shows
  const value = info ? (dollars !== null ? usd(dollars) : dropAmount(info)) : "…";

  /** `fresh`: the wallet the welcome just made or signed in to: the claim starts by itself. If the browser won't
   *  ask for the passkey without a tap, the Claim button is there, no error shown. */
  async function claim(fresh?: SafeAccount) {
    const account = fresh ?? acct;
    if (!account || !code) return;
    setBusy("sign");
    setError(null);
    let signed = false;
    try {
      const sig = await dropSig(account, `claim ${code}`);
      signed = true;
      setBusy("send");
      const r = await fetch("/api/drop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, wallet: account.address, sig }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        if (r.status === 409 || r.status === 410) clearStash();
        throw new Error(j.error || `error ${r.status}`);
      }
      clearStash();
      setDone(true);
    } catch (e: any) {
      if (signed || !fresh) setError(friendly(e));
    } finally {
      setBusy(null);
    }
  }

  const header = (
    <div className="stack center">
      {account && <img className="mark" src="/mark.png" alt="" style={{ width: 96, margin: "0 auto" }} />}
      <div className="fine">{done ? "It's in your wallet" : info?.closed ? info.name : "You get"}</div>
      <div className="big">
        {!info ? <span style={{ fontSize: 56, fontWeight: 700 }}>…</span> : dollars !== null ? <Money dollars={dollars} get size={56} /> : <Money amount={formatUnits(BigInt(info.amount), info.decimals)} symbol={info.token.toUpperCase()} get size={40} />}
      </div>
      {info && !info.closed && <div className="fine">{dropAmount(info)} on <Net chainId={info.chainId} /></div>}
    </div>
  );

  if (done)
    return (
      <div className="app">
        <div className="welcome">
          {header}
          <a className="btn btn-green wide" href="/">Open my wallet</a>
        </div>
      </div>
    );

  if (info?.closed)
    return (
      <div className="app">
        <div className="welcome">
          {header}
          <p>{info.closed}</p>
          <a className="btn btn-green wide" href="/">Open Instant Wallet</a>
        </div>
      </div>
    );

  // no wallet on this phone yet: make one first (its address exists before it's on chain)
  if (!account)
    return (
      <>
        <div className="app" style={{ paddingBottom: 0 }}>{header}</div>
        <SafeWelcome
          onReady={a => {
            saveAccount(a);
            setAccount(a);
            claim(a);
          }}
        />
      </>
    );

  return (
    <div className="app">
      <div className="welcome">
        {header}
        <button className="btn btn-green wide" onClick={() => claim()} disabled={!!busy || !info}>
          {busy ? "Claiming…" : `Claim ${value}`}
        </button>
        {busy === "send" && (
          <>
            <TimedBar ms={info?.chainId === 1 ? 25_000 : 6_000} />
            <p className="fine center">Sending it to your wallet{info?.chainId === 1 && <> (<Net chainId={1} /> takes up to half a minute)</>}.</p>
          </>
        )}
        {error && <ErrorLine text={error} />}
        {!busy && <p className="fine center">{bio()} once more: it proves the wallet is yours.</p>}
      </div>
    </div>
  );
}
