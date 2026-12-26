"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Address, type Hash, formatUnits, parseUnits, zeroAddress } from "viem";
import { chainById, explorerTx, nativeSymbol } from "@/lib/chains";
import { amount as fmtAmount, usd, addressIn } from "@/lib/format";
import { isClaimLink } from "@/lib/claim";
import { isXdai } from "@/lib/brand";
import { dropCode } from "@/lib/dropClient";
import { isLocal } from "@/lib/local";
import { rememberPaid } from "@/lib/names";
import { parse } from "@/lib/parse";
import { openWalletConnect } from "@/lib/walletconnect";
import { transfer } from "@/lib/safe/core";
import type { Quote } from "@/lib/safe/fee";
import { type FeeToken, type Signer, type Stage, Late, Shared, asItself, budgetSend, feeCalls, feeMoved, feeCoinNames, getQuote, itselfSend, ownersSend, pickFee, plan, sendKind, queueNote, signThenQueue, signerLabel, signerOptions, usesWedgie } from "@/lib/safe/send";
import { hotAvailable } from "@/lib/safe/hot";
import type { ChainState, SafeAccount } from "@/lib/safe/state";
import { Wedgie, wedgieSupported } from "@/lib/safe/wedgie";
import type { Asset } from "@/lib/types";
import { CoinChart } from "../CoinChart";
import { Net, AddressInput, AmountBox, DoneBar, Money, NameMoved, Proven, SendOrSwap, Who, FromMine, MineGo, stageLabel, useSheetBack, openFocus, useOfferMine, useRelayFunded, Fee } from "../bits";
import { Scanner } from "../Scanner";
import { Select, assetOpt } from "./Pick";
import { friendly } from "@/lib/friendly";
import { SignerChoice } from "./Pick";
import { Progress } from "./Progress";
import { ErrorLine } from "./WedgieButton";
import { WhatItDoes } from "./WhatItDoes";


/**
 * Send: who → what → how much → review (which keys, the fee) → sign → the relay sends. The burner alone covers
 * level 1, and its daily budget after that; bigger moves ask for the other keys (the wedgie).
 */
export function SafeSend({
  account,
  assets,
  states,
  start,
  amount,
  to,
  scanned,
  chart,
  onSwap,
  onDone,
}: {
  account: SafeAccount;
  assets: Asset[];
  states: ChainState[];
  start?: Asset;
  amount?: string; // back from Swap: what was typed there
  to?: string; // back from Swap: who was typed here before
  chart?: boolean; // opened by a tap on a coin's row: its price chart on top
  onSwap: (asset: Asset | undefined, amount: string, to: string) => void; // the Swap half of <SendOrSwap>
  scanned?: string; // a payment request link that opened the app: filled in as if scanned
  onDone: () => void;
}) {
  const [toInput, setToInput] = useState(to ?? "");
  const [scanning, setScanning] = useState(!start && !scanned && to === undefined);
  // the scanner opened from the form: swiping it away goes back to the form
  const [scanFromForm, setScanFromForm] = useState(false);
  const leaveScan = useCallback(() => {
    setScanning(false);
    setScanFromForm(false);
  }, []);
  useSheetBack(scanning && scanFromForm ? leaveScan : null);
  const [resolved, setResolved] = useState<Address | null>(null);
  const [toName, setToName] = useState<string | null>(null); // the name that was looked up: as typed, or lil.inst.eth for a bare "lil"
  const key = (a: { chainId: number; asset: string }) => `${a.chainId}:${a.asset.toLowerCase()}`;
  const [pick, setPick] = useState<string | null>(start ? key(start) : null);
  const [amountIn, setAmountIn] = useState(amount ?? ""); // always the token amount (<AmountBox> takes dollars and works it out)
  const [asCoin, setAsCoin] = useState(false); // the box opens on the coin: a payment request names a coin amount
  const [stage, setStage] = useState<"form" | "review" | Stage | "done">("form");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [hash, setHash] = useState<Hash>();
  const [error, setError] = useState<string | null>(null);

  const found = useMemo(() => assets.find(a => key(a) === pick) ?? null, [assets, pick]);
  // Max empties the coin: once sent it's off the list, and this screen still says which coin and network it was
  const was = useRef<Asset | null>(null);
  if (found) was.current = found;
  const asset = found ?? (stage !== "form" && was.current && key(was.current) === pick ? was.current : null);
  useEffect(() => {
    if (!pick && assets.length) setPick(key(assets[0]));
  }, [assets, pick]);
  const chainId = asset?.chainId ?? 8453;
  const st = states.find(s => s.chainId === chainId);
  const itself = asItself(account, st); // watching a plain address: its own browser wallet executes, no fee
  const usdcAddr = chainById(chainId)?.usdc;
  const usdcHeld = assets.find(a => a.chainId === chainId && a.asset.toLowerCase() === usdcAddr?.toLowerCase());
  const ethHeld = assets.find(a => a.chainId === chainId && a.asset === zeroAddress);

  let base: bigint | null = null;
  try {
    base = asset && amountIn ? parseUnits(amountIn, asset.decimals) : null;
  } catch {
    base = null;
  }
  const price = asset?.price || null;
  const tooMuch = !!asset && base !== null && base > BigInt(asset.balance);

  // the fee: in the token being sent when it's USDC or ETH, else USDC if there's enough, else ETH
  const sendingUsdc = !!asset && asset.asset.toLowerCase() === usdcAddr?.toLowerCase();
  const sendingEth = asset?.asset === zeroAddress;
  // the limit is kept in the coin, so its dollar value moves with the price: say so before Review (Austin 12-11: the
  // same dollars fit one day and needed 2 signatures the next). The fee can still tip a send at the very edge over.
  const overLimit = !!st?.budget && st.threshold > 1 && base !== null && (sendingEth ? base > st.budget.eth : sendingUsdc ? base > st.budget.usdc : false);
  const feeOf = (q: typeof quote, amount: bigint): FeeToken =>
    pickFee(q, sendingEth ? "eth" : sendingUsdc ? "usdc" : null, { usdc: BigInt(usdcHeld?.balance ?? "0"), eth: BigInt(ethHeld?.balance ?? "0") }, amount);
  const sameAs = (t: FeeToken) => (t === "usdc" && sendingUsdc) || (t === "eth" && sendingEth); // the fee is in the coin being sent
  const feeToken = feeOf(quote, base ?? 0n);
  const fee = quote ? BigInt(feeToken === "usdc" ? quote.feeUsdc : quote.feeEth) : 0n;
  const feeLabel = quote ? <Fee fee={quote} token={feeToken} coin={nativeSymbol(chainId)} /> : "…";
  const p = st && asset && base !== null ? plan(st, account, asset.asset as Address, base, fee, sameAs(feeToken)) : null;
  // which keys sign a big move: the first way this device can, unless the user picks another
  const options = st && p?.path === "owners" && st.threshold > 1 && !signThenQueue(st, account) ? signerOptions(st, account) : [];
  const [chosen, setChosen] = useState<Signer[] | null>(null);
  const signers: Signer[] = p?.path === "owners" && chosen && options.some(o => o.ready && o.signers.join() === chosen.join()) ? chosen : (p?.signers ?? []);
  useEffect(() => {
    // another set of keys can be another kind of send (the wedgie verifies in Solidity): quote that one
    if (stage !== "review" || !st || p?.path !== "owners" || !quote) return;
    let live = true;
    sendKind(account, st, "owners", signers)
      .then(k => (k === quote.kind ? null : getQuote(chainId, k)))
      .then(q => live && q && setQuote(q))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [signers.join(), stage, quote?.kind]); // quote?.kind: the first fee lands after this ran (Back, then Review, with other signers picked)
  // the fee follows gas while you look at it (EXPECTATIONS #6): the same kind of send, asked again every 15 s.
  // Not once signing starts: what you signed is what's shown.
  const live = useRef({ stage, kind: quote?.kind, quote });
  live.current = { stage, kind: quote?.kind, quote };
  useEffect(() => {
    if (stage !== "review") return;
    const t = setInterval(() => {
      const k = live.current.kind;
      if (document.hidden || !k) return;
      getQuote(chainId, k)
        // the one on screen stands until the fee has really moved, as on Send everything: Sign doesn't blink
        .then(q => live.current.stage === "review" && live.current.kind === k && (!live.current.quote || feeMoved(live.current.quote, q)) && (fit.current(q), setQuote(q)))
        .catch(() => {});
    }, 15_000);
    return () => clearInterval(t);
  }, [stage, chainId]);
  const feeBalance = feeToken === "usdc" ? BigInt(usdcHeld?.balance ?? "0") : BigInt(ethHeld?.balance ?? "0");
  const spentInFeeToken = (feeToken === "usdc" && sendingUsdc) || (feeToken === "eth" && sendingEth) ? (base ?? 0n) : 0n;
  const feeShort = !!quote && feeBalance < spentInFeeToken + fee;
  const ready = !!resolved && !!asset && base !== null && base > 0n && !tooMuch;
  // why Review is grey, on a hover (Austin 12-01: atg..eth looked right and nothing said it wasn't)
  const why = ready ? undefined : !toInput.trim() ? "Add who to send to." : !resolved ? `No address for ${toInput.trim()}. Check the spelling.` : !asset ? "Nothing to send yet." : tooMuch ? "More than you have." : "Add an amount.";

  const asking = useRef(0); // the newest ask: an older one's fee (another network's, after Back) is dropped
  const [early, setEarly] = useState(false);
  async function review() {
    const n = ++asking.current;
    setError(null);
    setStage("review");
    setQuote(null);
    try {
      if (itself) return;
      if (!st || !asset || base === null) return setEarly(true); // Review before the wallet was read: asked as soon as it is
      const q = await quoteFor(base);
      if (asking.current === n) (fit.current(q), setQuote(q));
    } catch (e: any) {
      if (asking.current === n) setError(friendly(e));
    }
  }
  useEffect(() => {
    if (!early || !st) return;
    setEarly(false);
    if (stage === "review" && !quote) review();
  }, [early, !!st]); // eslint-disable-line react-hooks/exhaustive-deps
  // the fee couldn't be read: ask again in 5 s, as a site's request does. Never sit on "…" with Sign off
  const noFee = stage === "review" && !quote && !!error && !itself;
  useEffect(() => {
    if (!noFee) return;
    const n = asking.current;
    const t = setInterval(() => {
      if (document.hidden || base === null) return;
      ask.current(base)
        .then(q => asking.current === n && live.current.stage === "review" && (setQuote(q), setError(null)))
        .catch(() => {});
    }, 5_000);
    return () => clearInterval(t);
  }, [noFee]); // eslint-disable-line react-hooks/exhaustive-deps

  const ask = useRef(quoteFor); // today's, not the one from when the timer was set (that one never saw the wallet's state)
  ask.current = quoteFor;
  async function quoteFor(amount: bigint) {
    if (!st || !asset) throw new Error("Still loading");
    // a first guess at the path (the budget check needs a fee), then the quote for that exact kind of send
    const same = sendingUsdc || sendingEth;
    const guess = plan(st, account, asset.asset as Address, amount, 0n, same);
    const k1 = await sendKind(account, st, guess.path, guess.signers);
    let q = await getQuote(chainId, k1);
    // with the real fee, the path can change (near the budget's edge): then quote that kind instead
    const t = feeOf(q, amount);
    const real = plan(st, account, asset.asset as Address, amount, BigInt(t === "usdc" ? q.feeUsdc : q.feeEth), sameAs(t));
    const k2 = await sendKind(account, st, real.path, real.signers);
    if (k2 !== k1) q = await getQuote(chainId, k2);
    return q;
  }

  // Max: the whole balance, less the fee when the fee is paid in this same token
  const [maxing, setMaxing] = useState(false);
  // The amount Max put in the box. A later fee (Review asks again, and gas moves) is taken out of the same balance, so
  // Max never ends on "Not enough … for this plus the fee". Typing any other amount ends it.
  const maxed = useRef<string | null>(null);
  const fit = useRef((_q: Quote) => {});
  fit.current = (q: Quote) => {
    if (!asset || itself || maxed.current === null || maxed.current !== amountIn || !(sendingUsdc || sendingEth)) return;
    const left = BigInt(asset.balance) - BigInt(sendingUsdc ? q.feeUsdc : q.feeEth);
    const t = formatUnits(left > 0n ? left : 0n, asset.decimals);
    maxed.current = t;
    setAmountIn(t);
  };
  const picked = useRef(pick);
  picked.current = pick;
  async function max() {
    if (!asset) return;
    setError(null);
    let amt = BigInt(asset.balance);
    // its own wallet pays the gas in the network's coin: every bit of another coin can go, no relay fee to leave.
    // The network's coin keeps the relay's fee back, as room for that gas
    if (itself ? sendingEth : sendingUsdc || sendingEth) {
      setMaxing(true);
      try {
        const q = await quoteFor(amt);
        if (picked.current !== pick) return setMaxing(false); // another coin was picked meanwhile: not its amount
        amt -= BigInt(sendingUsdc ? q.feeUsdc : q.feeEth);
      } catch (e: any) {
        setMaxing(false);
        return setError(friendly(e));
      }
      setMaxing(false);
    }
    if (amt < 0n) amt = 0n;
    const t = formatUnits(amt, asset.decimals);
    maxed.current = t;
    setAmountIn(t);
  }

  function onScan(text: string) {
    setScanning(false);
    const drop = !isLocal() && dropCode(text); // a copy on your own computer has no drops
    if (drop) return void (window.location.href = `/d#${drop}`); // a drop's QR (any host): claim it into this wallet
    if (isClaimLink(text)) return void (window.location.href = `/claim${new URL(text.trim()).hash}`); // a claim card (any host): claim it into this wallet
    const r = parse(text);
    if (r.kind === "wc") return void (onDone(), openWalletConnect(r.uri)); // a site's WalletConnect QR: connect to it
    if (r.kind !== "pay") return setError("That QR isn't an address.");
    setToInput(r.to);
    const find = (chainId?: number) => assets.find(a => (!chainId || a.chainId === chainId) && (!r.asset || a.asset.toLowerCase() === r.asset.toLowerCase()));
    // no network named: on xdai.io an old Burner link (/0x…;5) meant xDAI on Gnosis, so Gnosis first if it's held there
    const home = !r.chainId && isXdai() ? find(100) : undefined;
    const m = home ?? (r.chainId || r.asset ? find(r.chainId) : undefined);
    if (r.chainId || r.asset || home) {
      if (!m) {
        setPick(null);
        setAmountIn("");
        return setError("You don't have that coin on that network.");
      }
      setPick(key(m));
    }
    const amt = r.amount ?? (r.amountBase !== undefined && m ? formatUnits(r.amountBase, m.decimals) : undefined);
    if (amt) {
      setAmountIn(amt);
      setAsCoin(true); // a payment request names the token amount
    }
  }

  const clip = () => navigator.clipboard?.readText().then(t => t.trim()).catch(() => "") ?? Promise.resolve("");
  // one Paste: it works out what the clipboard holds. A WalletConnect code connects, a payment link or claim card
  // works like a scan, anything else (an address, a name) goes in To
  async function paste() {
    const t = await clip();
    if (!t) return;
    if (dropCode(t) || isClaimLink(t) || parse(t).kind !== "unknown") return onScan(t);
    setToInput(addressIn(t));
  }

  useEffect(() => {
    if (scanned) onScan(scanned);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // I'll pay the gas and execute: MetaMask or Rainbow sends it and pays the gas, no relay and no fee (Austin 11-13: you can
  // always run your own tx, on our site too, and on a copy with no relay)
  const [canSelf, setCanSelf] = useState(false);
  useEffect(() => setCanSelf(hotAvailable()), [stage]);

  const going = useRef(false); // a second tap while the wedgie connects is not a second send
  async function send(self = false) {
    if (!resolved || !asset || base === null || !st || !p || going.current) return;
    going.current = true;
    setError(null);
    let wedgie: Wedgie | null = null;
    try {
      const calls = [transfer(asset.asset as Address, resolved, base)];
      const onStage = (s: Stage, h?: Hash) => {
        setStage(s);
        if (h) setHash(h);
      };
      if (!itself && st && usesWedgie(account, st, signers) && wedgieSupported()) wedgie = await Wedgie.connect(); // a computer: it signs here too
      const h = itself
        ? await itselfSend({ account, state: st, calls, onStage })
        : p.path === "budget"
          ? await budgetSend({ account, state: st, calls, feeToken, quote: quote ?? undefined, self, onStage })
          : await ownersSend({ account, state: st, calls, signers, feeToken, wedgie, quote: quote ?? undefined, self, onStage, label: `Send ${what} to ${toName ?? resolved}` });
      setHash(h);
      setStage("done");
      if (toName) rememberPaid(toName, resolved);
    } catch (e: any) {
      if (e instanceof Shared) return; // its page has the sheet now
      setError(friendly(e));
      if (!(e instanceof Late)) setStage("review"); // it's out: no second Sign, it could pay twice
    } finally {
      going.current = false;
      await wedgie?.close();
    }
  }

  const what = asset && amountIn ? `${fmtAmount(amountIn)} ${asset.symbol}` : "";
  // a copy on your own computer, its relay empty (Fund your relay): its dark button executes from my wallet, and
  // once it's funded the fee is asked for again
  useOfferMine(stage === "review" && !itself && canSelf && st?.deployed && p ? () => send(true) : null);
  const funded = useRelayFunded();
  useEffect(() => {
    if (funded && stage === "review" && !quote) review();
  }, [funded]); // eslint-disable-line react-hooks/exhaustive-deps


  if (stage === "done" && resolved) {
    const url = hash && explorerTx(chainId, hash);
    return (
      <div className="stack center">
        <div style={{ fontSize: 64 }}>✓</div>
        <h2>Executed</h2>
        {asset && <Money amount={amountIn} symbol={asset.symbol} usd={asset.price ? Number(amountIn) * asset.price : null} />}
        <div>
          <Who inline address={resolved} chain={chainId} label={toName ?? undefined} />
        </div>
        <DoneBar onDone={onDone} href={url} />
      </div>
    );
  }

  if (stage !== "form" && resolved && asset && base !== null) {
    const busy = stage !== "review";
    const ran = !!quote && !!st?.deployed; // a wallet not yet on this network can't be run
    return (
      <div className="stack confirm">
        {/* said once (Austin 11-10): dollars, the coin, who. The run still happens: it speaks only when something is wrong */}
        <h2>
          Send {asset.price ? `${usd(Number(amountIn) * asset.price)} of ${asset.symbol}` : what} to <Who flat address={resolved} chain={chainId} label={toName ?? undefined} />?
        </h2>
        <div className="card">
          {/* only while you decide: once it's signed the run has nothing left to say */}
          {ran && quote && !busy && <WhatItDoes quiet same={`${asset.asset}|${base}|${resolved}`} chainId={chainId} safe={account.address} calls={[transfer(asset.asset as Address, resolved, base), ...feeCalls(quote, feeToken)]} />}
          <div className="line">
            <span>To</span>
            <Who address={resolved} chain={chainId} label={toName ?? undefined} />
          </div>
          {toName && <NameMoved name={toName} address={resolved} />}
          <div className="line">
            <span>Network</span>
            <span><Net chainId={chainId} /></span>
          </div>
          {!itself && (
            <div className="line">
              <span>Fee</span>
              <span>{feeLabel}</span>
            </div>
          )}
          <div className="line">
            <span>Signed by</span>
            {itself ? <span>Browser wallet</span> : p ? <SignerChoice options={options} value={signers} onChange={setChosen} disabled={busy} label={st && signers.length ? signerLabel(account, st, signers) : undefined} note={p.path === "budget" ? "daily limit" : st ? queueNote(st, account) : undefined} /> : <span>…</span>}
          </div>
          {!st?.deployed && !itself && (
            <div className="line">
              <span>First one here</span>
              <span className="fine">sets up your wallet on <Net chainId={chainId} /></span>
            </div>
          )}
        </div>
        {feeShort && sameAs(feeToken) && <p className="err">Not enough {feeToken === "usdc" ? "USDC" : nativeSymbol(chainId)} on <Net chainId={chainId} /> for this plus the fee.</p>}
        {feeShort && !sameAs(feeToken) && <p className="err">No {feeCoinNames(chainId)} on <Net chainId={chainId} /> for the fee. Swap some {asset?.symbol} to one first.</p>}
        {error && <ErrorLine text={error} />}
        {itself ? (
          <MineGo address={account.address} chainId={chainId} busy={busy ? stageLabel(stage) : undefined} onGo={() => send()} onError={setError} />
        ) : (
          <button className="btn btn-green wide" onClick={() => send()} disabled={busy || !quote || feeShort}>
            {busy ? stageLabel(stage) : "Sign"}
          </button>
        )}
        {!busy && canSelf && st?.deployed && p && !quote?.self && (
          <FromMine onClick={() => send(true)} />
        )}
        <Progress stage={stage} chainId={chainId} hash={hash} />
        {!busy && (
          <button className="btn wide" onClick={() => (asking.current++, setStage("form"))}>
            Back
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="stack">
      {chart && !scanning && asset && <CoinChart key={`${asset.chainId}:${asset.asset}`} a={asset} />}
      {scanning ? <h2>Send or scan</h2> : <SendOrSwap on="send" onOther={() => onSwap(asset ?? undefined, amountIn, toInput)} />}
      {scanning && <Scanner short onResult={onScan} />}
      {/* the one To box, on the scan screen and on the form (the scan pill only on the form: the scan screen is the scanner) */}
      <div className="field">
        <label>To</label>
        <AddressInput
          value={toInput}
          onText={setToInput}
          onChange={(a, name) => (setResolved(a), setToName(name ?? null))}
          chain={chainId}
          scan={!scanning}
          autoFocus={openFocus && !scanning && !toInput}
          onScan={() => (setScanFromForm(true), setScanning(true))}
          onEnter={scanning ? leaveScan : undefined}
        />
      </div>
      {scanning ? (
        <>
          {/* typed or pasted instead of scanned: green once it is an address or a name that points somewhere */}
          <button className="btn btn-green wide" disabled={!resolved} onClick={leaveScan}>
            {resolved ? <>Send to <Who flat address={resolved} chain={chainId} label={toName ?? undefined} /></> : "Send"}
          </button>
          <button className="btn wide" onClick={paste}>
            Paste
          </button>
        </>
      ) : (
        <>
          <div className="field">
            <label>What</label>
            {assets.length ? (
              <Select
                value={asset ? assetOpt(asset) : null}
                options={assets.map(assetOpt)}
                onPick={k => {
                  setPick(k);
                  setAmountIn("");
                  setAsCoin(false);
                }}
              />
            ) : (
              <p className="fine">Nothing to send yet.</p>
            )}
          </div>

          {asset && (
            <div className="field">
              <label>Amount</label>
              {/* the shared box: dollars first, the pill switches to the coin (the same in Swap, Share, Request, Limits) */}
              <AmountBox
                key={`${key(asset)}:${asCoin}`}
                autoFocus={openFocus && !!toInput}
                value={amountIn}
                onChange={setAmountIn}
                symbol={asset.symbol}
                decimals={asset.decimals}
                price={price}
                onMax={max}
                maxing={maxing}
                startCoin={asCoin}
                right={
                  st?.budget && (sendingUsdc || sendingEth)
                    ? `Daily limit left: ${sendingUsdc ? `${fmtAmount(formatUnits(st.budget.usdc, 6))} USDC` : price ? usd(Number(formatUnits(st.budget.eth, 18)) * price) : `${fmtAmount(formatUnits(st.budget.eth, 18))} ${nativeSymbol(chainId)}`}`
                    : <>You have <Proven a={asset}>{b => (b.usd ? usd(b.usd) : `${fmtAmount(b.formatted)} ${b.symbol}`)}</Proven></>
                }
              />
              {tooMuch && <span className="err">More than you have</span>}
              {overLimit && !tooMuch && <span className="warn-note">Over the daily limit. Needs {st!.threshold} signatures.</span>}
            </div>
          )}
          {error && <ErrorLine text={error} />}
          <button className="btn btn-green wide" disabled={!ready} title={why} onClick={review}>
            Review
          </button>
        </>
      )}
    </div>
  );
}
