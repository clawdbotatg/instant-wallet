"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { type Hash, formatUnits, getAddress, parseUnits, zeroAddress } from "viem";
import { CHAINS, chainById, codeOnce, explorerAddress, explorerTx, publicClient, nativeSymbol } from "@/lib/chains";
import { amount as fmtAmount, compactUsd, usd } from "@/lib/format";
import { abi } from "@/lib/safe/core";
import type { Quote } from "@/lib/safe/fee";
import { type FeeToken, type Signer, type Stage, Late, Shared, Stale, asItself, feeCalls, feeCoinNames, getQuote, itselfSend, landsFee, ownerSigners, ownersSend, pickFee, sendKind, queueNote, signThenQueue, signerLabel, signerOptions, usesWedgie } from "@/lib/safe/send";
import type { ChainState, SafeAccount } from "@/lib/safe/state";
import { POPULAR, type SwapRoute, type Token, swapCalls } from "@/lib/safe/swap";
import { cowCan, cowQuote, cowSend } from "@/lib/safe/cowSend";
import { uniswapRoute } from "@/lib/safe/uniswap";
import { Wedgie, wedgieSupported } from "@/lib/safe/wedgie";
import { hotAvailable } from "@/lib/safe/hot";
import type { Asset } from "@/lib/types";
import { CoinChart } from "../CoinChart";
import { Net, AmountBox, DoneBar, Eject, Money, Proven, SendOrSwap, TimedBar, TokenIcon, Who, FromMine, MineGo, stageLabel, openFocus, useOfferMine, useRelayFunded, Fee, FeeOf } from "../bits";
import { ChainSelect, type Opt, Select, SignerChoice, assetOpt } from "./Pick";
import { Progress, TimeBar } from "./Progress";
import { friendly } from "@/lib/friendly";
import { isLocal, noExt } from "@/lib/local";
import { ErrorLine } from "./WedgieButton";
import { WhatItDoes } from "./WhatItDoes";

const SLIPPAGE_BPS = 50;
const tokenOf = (a: Asset): Token => ({ chainId: a.chainId, address: a.asset, symbol: a.symbol, decimals: a.decimals, logo: a.logo, priceUsd: a.price ?? undefined });
/** A search hit: a token plus its name and how deep its pools are (what tells the real coin from its copies). */
type Found = Token & { name: string; liquidityUsd?: number };
const tokenOpt = (t: Token | Found): Opt => ({
  key: t.address,
  icon: <TokenIcon symbol={t.symbol} asset={t.address} chainId={t.chainId} logo={t.logo} size={28} />,
  label: t.symbol,
  right:
    "name" in t ? (
      <span className="fine">
        {t.liquidityUsd ? `${compactUsd(t.liquidityUsd)} pool · ` : ""}
        <Who flat plain address={t.address} size={14} />
      </span>
    ) : undefined,
  search: `${t.symbol} ${"name" in t ? t.name : ""} ${t.address}`,
});
const same = (x: { chainId: number; address: string }, y: { chainId: number; address: string }) =>
  x.chainId === y.chainId && x.address.toLowerCase() === y.address.toLowerCase();

/** A test hook: localStorage "iws.swapVia" = "uniswap" | "lifi" | "cow" forces one source. On a phone: open the
 * site with ?swapVia=cow, which holds until that tab is closed. */
function forcedVia(): string | null {
  try {
    const q = new URLSearchParams(location.search).get("swapVia");
    if (q) sessionStorage.setItem("iws.swapVia", q);
    return sessionStorage.getItem("iws.swapVia") ?? localStorage.getItem("iws.swapVia");
  } catch {
    return null;
  }
}

/**
 * Swap any asset you hold for any token, here or on another chain (docs/SWAP.md). Uniswap (on chain) and LI.FI
 * are both asked; the one that lands more wins. Signed like a big send: by the owners (Face ID alone at level 1).
 * fund: "Add gas on X" from Keys: from what you hold elsewhere to X's own coin, enough for a few changes there
 * (the Safe has the same address on every network, so it lands in this wallet).
 */
export function SafeSwap({
  account,
  assets,
  states,
  start,
  amount,
  fund,
  chart,
  onSend,
  onDone,
}: {
  account: SafeAccount;
  assets: Asset[];
  states: ChainState[];
  start?: Asset;
  amount?: string; // from Send: what was typed there
  fund?: number;
  chart?: boolean; // opened by a tap on a coin's row: its price chart on top
  onSend?: (asset: Asset | undefined, amount: string) => void; // the Send half of <SendOrSwap>; none when opened from Apps (the frame's bar says Swap)
  onDone: () => void;
}) {
  const key = (a: { chainId: number; asset: string }) => `${a.chainId}:${a.asset.toLowerCase()}`;
  // funding: the biggest USDC or coin you hold on another network (the cheapest to bridge), else the biggest anything
  const fundFrom = () => {
    const elsewhere = assets.filter(a => a.chainId !== fund).sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0));
    const plain = (a: Asset) => a.asset === zeroAddress || a.asset.toLowerCase() === chainById(a.chainId)?.usdc?.toLowerCase();
    return elsewhere.find(plain) ?? elsewhere[0];
  };
  const first = start ?? (fund ? fundFrom() : undefined) ?? assets[0];
  const [fromKey, setFromKey] = useState<string | null>(first ? key(first) : null);
  const [stage, setStage] = useState<"form" | Stage | "done">("form");
  const [amountIn, setAmountIn] = useState(amount ?? "");
  const found = useMemo(() => assets.find(a => key(a) === fromKey) ?? null, [assets, fromKey]);
  // Max empties the coin: once swapped it's off the list, and this screen still says which coin and network it was
  const was = useRef<Asset | null>(null);
  if (found) was.current = found;
  const from = found ?? (stage !== "form" && was.current && key(was.current) === fromKey ? was.current : null);
  const chainId = from?.chainId ?? CHAINS[0].id;
  const [toChain, setToChain] = useState(fund ?? chainId);
  const [to, setTo] = useState<Token | null>(null);
  const [routes, setRoutes] = useState<{ uni: SwapRoute | null; lifi: SwapRoute | null; lifiErr?: string; cow?: SwapRoute | null } | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [tick, setTick] = useState(0);
  const routeRef = useRef<SwapRoute | null>(null); // the price on screen, for the quiet re-quote
  const askedRef = useRef("");
  const [fee, setFee] = useState<Quote | null>(null);
  const [hash, setHash] = useState<Hash>();
  const [error, setError] = useState<string | null>(null);
  const [arrival, setArrival] = useState<{ status: string; substatus?: string } | null>(null);

  useEffect(() => {
    if (!fromKey && assets.length) setFromKey(key(assets[0]));
  }, [assets, fromKey]);
  // a new "From" chain: swap on that chain unless the user picks another
  useEffect(() => {
    if (!fund) setToChain(chainId);
  }, [chainId, fund]);

  // funding: about three wallet changes' worth of gas there (at least $0.50), in the "From" token
  useEffect(() => {
    if (!fund || !from?.price) return;
    let gone = false;
    getQuote(fund, "first-setup")
      .then(q => {
        const usdNeed = Math.max(0.5, Math.ceil((Number(q.feeUsdc) / 1e6) * 3 * 2) / 2);
        if (!gone) setAmountIn(a => a || String(Number((usdNeed / from.price!).toPrecision(3))));
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [fund, from]);

  // the "To" choices on the chosen chain: well-known tokens + what you hold there, never the "From" token itself
  const choices = useMemo(() => {
    const list: Token[] = (POPULAR[toChain] ?? []).map(t => ({ ...t, chainId: toChain }));
    for (const a of assets) if (a.chainId === toChain && !list.some(t => same(t, tokenOf(a)))) list.push(tokenOf(a));
    if (to && to.chainId === toChain && !list.some(t => same(t, to))) list.push(to); // a pasted custom token
    return list.filter(t => !from || !same(t, tokenOf(from)));
  }, [toChain, assets, from, to]);
  // typed in the "To" box: search every token on that chain (well-known ones + anything with a pool)
  const [query, setQuery] = useState("");
  const [others, setOthers] = useState<Found[]>([]);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    setOthers([]);
    if (query.length < 2) return setSearching(false);
    setSearching(true);
    const ctl = new AbortController();
    const timer = setTimeout(async () => {
      const j = await fetch(`/api/swap/tokens?chain=${toChain}&q=${encodeURIComponent(query)}`, { signal: ctl.signal })
        .then(r => r.json())
        .catch(() => null);
      if (ctl.signal.aborted) return;
      setOthers(j?.tokens ?? []);
      setSearching(false);
    }, 300);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [query, toChain]);
  const toOptions = useMemo(
    () => [...choices, ...others.filter(t => !choices.some(c => same(c, t)) && (!from || !same(t, tokenOf(from))))],
    [choices, others, from],
  );
  // not a well-known token or one you hold: say so, with its address, since anyone can make a token with any name
  const unknownTo = !!to && !(POPULAR[to.chainId] ?? []).some(t => same({ ...t, chainId: to.chainId }, to)) && !assets.some(a => same(tokenOf(a), to));

  // a sensible default: USDC → ETH, anything else → USDC, same chain
  useEffect(() => {
    if (to && to.chainId === toChain && (!from || !same(to, tokenOf(from)))) return;
    const usdc = chainById(toChain)?.usdc;
    const pick = fund ? zeroAddress : from && usdc && same(tokenOf(from), { chainId: toChain, address: usdc }) ? zeroAddress : usdc;
    setTo(choices.find(t => t.address.toLowerCase() === pick?.toLowerCase()) ?? choices[0] ?? null);
  }, [toChain, from, choices, to]);

  // a custom token: its contract address on the "To" chain
  async function customTo(v: string): Promise<string | null> {
    const address = getAddress(v);
    const pc = publicClient(toChain);
    const [symbol, decimals] = await Promise.all([
      pc.readContract({ address, abi: abi.erc20, functionName: "symbol" }),
      pc.readContract({ address, abi: abi.erc20, functionName: "decimals" }),
    ]).catch(() => [null, null] as const);
    if (symbol === null || decimals === null) return `That isn't a coin on ${chainById(toChain)?.name}.`;
    setTo({ chainId: toChain, address, symbol: String(symbol), decimals: Number(decimals) });
    return null;
  }

  let base: bigint | null = null;
  try {
    base = from && amountIn ? parseUnits(amountIn, from.decimals) : null;
  } catch {
    base = null;
  }
  const tooMuch = !!from && base !== null && base > BigInt(from.balance);
  const st = states.find(s => s.chainId === chainId);
  const itself = asItself(account, st); // watching a plain address: its own browser wallet executes, no fee
  // which keys sign: the first way this device can, unless the user picks another
  const options = st && st.threshold > 1 && !signThenQueue(st, account) ? signerOptions(st, account) : [];
  const [chosen, setChosen] = useState<Signer[] | null>(null);
  const signers: Signer[] =
    chosen && options.some(o => o.ready && o.signers.join() === chosen.join()) ? chosen : st ? ownerSigners(st, account) : [account.burnerSigner];
  const needsComputer = options.length > 0 && !options.some(o => o.ready);

  // quotes: both sources at once, again every 20 s while the form is up
  useEffect(() => {
    if (stage !== "form") return;
    // not while the tab is hidden; at once when it's back, if a round was skipped
    let skipped = false;
    const t = setInterval(() => (document.hidden ? (skipped = true) : setTick(n => n + 1)), 20_000);
    const back = () => {
      if (document.hidden || !skipped) return;
      skipped = false;
      setTick(n => n + 1);
    };
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", back);
    };
  }, [stage]);
  useEffect(() => {
    if (stage !== "form") return; // signing or done: keep the route the user is signing
    // the 20 s re-quote of the same swap is quiet: the card and the Swap button stay as they are until the new
    // price is in (they went blank and off every 20 s). A new coin or amount, or a price past its time, starts over.
    const asked = `${fromKey}|${base?.toString()}|${to?.chainId}|${to?.address}`;
    const held = routeRef.current;
    const quiet = asked === askedRef.current && !!held && held.until > Date.now() && !tooMuch;
    askedRef.current = asked;
    if (!quiet) {
      setRoutes(null);
      setFee(null);
    }
    if (!from || !to || base === null || base <= 0n || tooMuch) return;
    let live = true;
    if (!quiet) setQuoting(true);
    const timer = setTimeout(async () => {
      const f = tokenOf(from);
      const sameChain = f.chainId === to.chainId;
      const force = forcedVia();
      const uniP =
        sameChain && force !== "lifi" && force !== "cow"
          ? uniswapRoute({ safe: account.address, from: f, to, amount: base!, slippageBps: SLIPPAGE_BPS, usdc: chainById(f.chainId)?.usdc }).catch(() => null)
          : Promise.resolve(null);
      const qs = new URLSearchParams({
        fromChain: String(f.chainId),
        toChain: String(to.chainId),
        fromToken: f.address,
        toToken: to.address,
        amount: base!.toString(),
        safe: account.address,
        slippageBps: String(SLIPPAGE_BPS),
      });
      // LI.FI gets a few seconds when Uniswap can answer too (it's the decentralized fallback); longer across chains
      const askLifi = (anon: boolean): Promise<SwapRoute | string> => {
        // Settings → No external traffic: LI.FI is never asked (no swaps between networks)
        if (noExt()) return Promise.resolve(sameChain ? "No Uniswap route from your node" : "Off: No external traffic is on");
        const p = new URLSearchParams(qs);
        if (anon) p.delete("safe");
        return fetch(`/api/swap/quote?${p}`, { signal: AbortSignal.timeout(sameChain ? 6_000 : 15_000) })
          .then(async r => {
            const j = await r.json();
            return r.ok ? (j as SwapRoute) : String(j.error || r.status);
          })
          .catch(e => (e?.name === "TimeoutError" ? "LI.FI didn't answer in time" : friendly(e)));
      };
      // when Uniswap can answer too, LI.FI is asked for a price with no wallet address: it learns the wallet only
      // on a swap it wins (then it's asked again, for the tx to sign)
      // the local copy, on one network: Uniswap from your node, and LI.FI only when Uniswap has no route. Across
      // networks only LI.FI can do it, so it's asked (and the screen says so)
      const bunker = isLocal() && sameChain && !force;
      const compare = sameChain && !force && !bunker;
      // CoW (lib/safe/cow.ts): no relay and no fee coin. Asked alongside on our site; never with No external traffic on
      const cowP = (force ? force === "cow" : !bunker) && !noExt() && cowCan(account, st, signers, f, to)
        ? codeOnce(f.chainId, account.burnerSigner) // CoW checks the order with this phone's signer on chain: not there yet, no CoW
            .then(c => (c && c !== "0x" ? cowQuote(f, to, base!, SLIPPAGE_BPS) : null))
            .then(r => (typeof r === "string" ? null : r), () => null)
        : Promise.resolve(null);
      let [uni, lifi, cow] = await Promise.all([uniP, force === "uniswap" || force === "cow" || bunker ? Promise.resolve<SwapRoute | string>("off") : askLifi(compare), cowP]);
      if (!live) return;
      if (bunker && !uni) lifi = await askLifi(false);
      if (!live) return;
      if (compare && (!uni || (typeof lifi !== "string" && BigInt(lifi.toAmount) > BigInt(uni.toAmount)))) lifi = await askLifi(false);
      if (!live) return;
      setQuoting(false);
      if (quiet && !uni && !cow && typeof lifi === "string") return; // a quiet re-quote that found nothing: the price on screen is still good
      setRoutes({ uni, lifi: typeof lifi === "string" ? null : lifi, lifiErr: typeof lifi === "string" ? lifi : undefined, cow });
    }, 450);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // base as a string: a new bigint each render
  }, [fromKey, base?.toString(), to?.chainId, to?.address, tick, stage, tooMuch, signers.join(), st?.deployed]);

  // the winner: whichever lands more of the same token (both pay the relay the same kind of fee)
  const best: SwapRoute | null = useMemo(() => {
    if (!routes) return null;
    const { uni, lifi } = routes;
    if (uni && lifi) return BigInt(uni.toAmount) >= BigInt(lifi.toAmount) ? uni : lifi;
    return uni ?? lifi;
  }, [routes]);

  // the fee: in the token being swapped when it's USDC or ETH, else USDC if it covers the fee, else ETH (pickFee)
  const usdcAddr = chainById(chainId)?.usdc;
  const usdcHeld = assets.find(a => a.chainId === chainId && a.asset.toLowerCase() === usdcAddr?.toLowerCase());
  const ethHeld = assets.find(a => a.chainId === chainId && a.asset === zeroAddress);
  const fromUsdc = !!from && from.asset.toLowerCase() === usdcAddr?.toLowerCase();
  const fromEth = from?.asset === zeroAddress;
  const feeFailed = useRef(false); // the error on screen is the fee's: gone when the next one lands
  const funded = useRelayFunded(); // a copy on your own computer: its relay just got its money, ask for the fee again
  useEffect(() => {
    if (!best || !st || itself) return;
    let live = true;
    if (funded) setError(null);
    (async () => {
      const k = await sendKind(account, st, "owners", signers, { swapGas: BigInt(best.gas) });
      const q = await getQuote(chainId, k, BigInt(best.gas));
      if (!live) return;
      setFee(q);
      if (feeFailed.current) setError(null);
      feeFailed.current = false;
    })().catch(e => live && ((feeFailed.current = true), setError(friendly(e))));
    return () => {
      live = false;
    };
  }, [best?.tx.data, signers.join(), itself, funded, !!st]); // !!st: a price that lands before the wallet is read
  // what the swap lands on this network pays the fee too: the fee is the batch's last call, after the swap (a Gnosis
  // user, 12-01: all in EURe on Gnosis, no xDAI or USDC, and no way back). Counted at the least the route may give.
  const lands = landsFee(best, chainId);
  const feeHave = { usdc: BigInt(usdcHeld?.balance ?? "0") + lands.usdc, eth: BigInt(ethHeld?.balance ?? "0") + lands.eth };
  const feeToken: FeeToken = pickFee(fee, fromEth ? "eth" : fromUsdc ? "usdc" : null, feeHave, base ?? 0n);
  const feeAmt = fee ? BigInt(feeToken === "usdc" ? fee.feeUsdc : fee.feeEth) : 0n;
  const feeBalance = feeHave[feeToken];
  const feeCoinIn = fromUsdc || fromEth || lands.usdc > 0n || lands.eth > 0n; // a coin that can pay the fee is part of this swap
  const spentInFeeToken = (feeToken === "usdc" && fromUsdc) || (feeToken === "eth" && fromEth) ? (base ?? 0n) : 0n;
  const relayShort = !itself && !!fee && feeBalance < spentInFeeToken + feeAmt;
  // CoW wins when it lands more (by enough to be worth its second Face ID), when nothing else has a route, or when
  // the wallet has no coin for the relay's fee: CoW takes its cost out of the coin being sold (a Gnosis user, 12-01)
  const cow = (!itself && routes?.cow) || null;
  const cowWins = !!cow && (!best || relayShort || BigInt(cow.toAmount) * 1000n > BigInt(best.toAmount) * 1003n);
  const route: SwapRoute | null = cowWins ? cow : best;
  const other = !route || !routes ? null : cowWins ? (best && BigInt(best.toAmount) < BigInt(cow!.toAmount) ? best : null) : route === routes.uni ? routes.lifi : routes.uni;
  routeRef.current = route;
  const feeShort = !cowWins && relayShort;
  const cowFeeN = cowWins && from ? Number(formatUnits(BigInt(cow!.cowFee ?? "0"), from.decimals)) : 0;
  const feeLabel = cowWins ? <FeeOf n={cowFeeN} symbol={cow!.from.symbol} dollars={from?.price ? cowFeeN * from.price : null} /> : fee ? <Fee fee={fee} token={feeToken} coin={nativeSymbol(chainId)} /> : "…";

  const picked = useRef(fromKey);
  picked.current = fromKey;
  async function max() {
    if (!from || !st) return;
    let bal = BigInt(from.balance);
    // its own wallet pays the gas in the network's coin: every bit of another coin can go, no relay fee to leave
    if (itself ? fromEth : fromUsdc || fromEth) {
      // leave room for the fee (a generous guess: the route isn't known yet)
      const q = await getQuote(chainId, await sendKind(account, st, "owners", signers, { swapGas: 600_000n }), 600_000n).catch(() => null);
      if (picked.current !== fromKey) return; // another coin was picked meanwhile: not its amount
      if (q) bal -= (BigInt(fromUsdc ? q.feeUsdc : q.feeEth) * 3n) / 2n;
    }
    setAmountIn(bal > 0n ? formatUnits(bal, from.decimals) : "0");
  }

  // your own browser wallet (MetaMask...) sends it and pays the gas: no relay, no fee
  const [canSelf, setCanSelf] = useState(false);
  useEffect(() => setCanSelf(hotAvailable()), [stage]);

  useOfferMine(stage === "form" && !itself && canSelf && st?.deployed && route && route.via !== "cow" && !needsComputer && !quoting ? () => swap(true) : null);

  const going = useRef(false); // a second tap while the wedgie connects or CoW is read is not a second swap
  async function swap(self = false) {
    if (!route || !st || (!fee && !self && !itself && route.via !== "cow") || going.current) return;
    if (route.until < Date.now()) return setTick(n => n + 1); // a stale price: get a fresh one first
    going.current = true;
    setError(null);
    let wedgie: Wedgie | null = null;
    try {
      const onStage = (s: Stage, h?: Hash) => {
        setStage(s);
        if (h) setHash(h);
      };
      if (!itself && st && usesWedgie(account, st, signers) && wedgieSupported()) wedgie = await Wedgie.connect(); // a computer: it signs here too
      // its own wallet sends the approval, then the swap: the price may run out while the approval lands
      const fresh = () => {
        if (route.until < Date.now()) throw new Stale("Signed, but the price expired. Sign again for the new price.");
      };
      const h = route.via === "cow" ? await cowSend({ account, state: st, route, onStage }) : itself ? await itselfSend({ account, state: st, calls: swapCalls(route), check: fresh, onStage }) : await ownersSend({
        account,
        state: st,
        calls: swapCalls(route),
        signers,
        feeToken,
        wedgie,
        quote: fee ?? undefined,
        swapGas: BigInt(route.gas),
        lands,
        self,
        onStage,
      });
      setHash(h);
      setStage("done");
    } catch (e: any) {
      if (e instanceof Shared) return; // its page has the sheet now
      setError(friendly(e));
      if (e instanceof Late) return; // it's out: no second Sign, it could swap twice
      setStage("form");
      if (e instanceof Stale) setTick(n => n + 1); // a fresh price now
    } finally {
      going.current = false;
      await wedgie?.close();
    }
  }

  // across chains: follow it until it lands
  const crossChain = !!route && route.from.chainId !== route.to.chainId;
  useEffect(() => {
    if (stage !== "done" || !crossChain || !hash || !route) return;
    let live = true;
    const poll = async () => {
      const j = await fetch(`/api/swap/status?hash=${hash}&fromChain=${route.from.chainId}&toChain=${route.to.chainId}`)
        .then(r => r.json())
        .catch(() => null);
      if (!live) return;
      if (j) setArrival(j);
      if (!j || (j.status !== "DONE" && j.status !== "FAILED")) setTimeout(poll, 5000);
    };
    poll();
    return () => {
      live = false;
    };
  }, [stage, crossChain, hash]);

  const outFmt = (r: SwapRoute, v: string) => `${fmtAmount(formatUnits(BigInt(v), r.to.decimals))} ${r.to.symbol}`;
  const toName = chainById(toChain)?.name;

  const fromUsd = from?.price && amountIn ? Number(amountIn) * from.price : route?.fromUsd;
  const toPrice = route?.to.priceUsd ?? other?.to.priceUsd ?? to?.priceUsd;
  const toUsd = route ? (route.toUsd ?? (toPrice ? Number(formatUnits(BigInt(route.toAmount), route.to.decimals)) * toPrice : undefined)) : undefined;

  // the quote's own coins: shown until the run answers, and when it has no answer
  const quoted = route ? (
    <>
      <Money amount={amountIn} symbol={route.from.symbol} usd={fromUsd} />
      <Money amount={formatUnits(BigInt(route.toAmount), route.to.decimals)} symbol={route.to.symbol} usd={toUsd} get />
    </>
  ) : null;

  if (stage === "done" && route) {
    const url = hash && explorerTx(chainId, hash);
    const landed = !crossChain || arrival?.status === "DONE";
    const failed = arrival?.status === "FAILED";
    return (
      <div className="stack center">
        <div style={{ fontSize: 64 }}>{failed ? "!" : landed ? "✓" : "⇄"}</div>
        <h2>{failed ? "The bridge failed" : landed ? "Executed" : <>On its way to <Net chainId={toChain} /></>}</h2>
        <div className="stack" style={{ gap: 4 }}>
          <Money amount={amountIn} symbol={route.from.symbol} usd={fromUsd} />
          <Money amount={formatUnits(BigInt(route.toAmount), route.to.decimals)} symbol={route.to.symbol} usd={toUsd} get />
          {crossChain && <span className="fine">on <Net chainId={toChain} /></span>}
        </div>
        {crossChain && !landed && !failed && <TimeBar seconds={route.seconds} label={`About ${Math.max(1, Math.round(route.seconds / 60))} min. You can close this.`} />}
        {failed && <p className="fine">{arrival?.substatus === "REFUNDED" ? <>Refunded to your wallet on <Net chainId={chainId} />.</> : "LI.FI usually refunds."}</p>}
        {arrival?.substatus === "PARTIAL" && <p className="fine">It arrived as a different coin (the bridge's fallback).</p>}
        <DoneBar onDone={onDone} href={url} />
      </div>
    );
  }

  const busy = stage !== "form";
  const lost = fromUsd && toUsd ? 1 - toUsd / fromUsd : null;
  // the same as the card you sign on Home: the batch we'd send (the swap + the fee), run by the simulator.
  // Not across networks (what you get lands on the other one), nor before the wallet is on this network.
  const ran = !!route && route.via !== "cow" && !!fee && !!from && !!to && !!st?.deployed && tokenOf(from).chainId === to.chainId;
  const ready = !!route && (itself || ((cowWins || !!fee) && !feeShort && !needsComputer)) && !quoting;

  return (
    <div className="stack swap">
      {chart && !fund && stage === "form" && from && <CoinChart key={`${from.chainId}:${from.asset}`} a={from} />}
      {fund ? <h2>Add gas on <Net chainId={fund} /></h2> : onSend && <SendOrSwap on="swap" disabled={busy} onOther={() => onSend(from ?? undefined, amountIn)} />}
      {fund && <p className="fine">Moves some to <Net chainId={fund} /> to pay for changes there.</p>}

      <div className="field">
        <label>From</label>
        {from ? (
          <Select
            value={assetOpt(from)}
            options={assets.map(assetOpt)}
            onPick={k => {
              setFromKey(k);
              setAmountIn("");
            }}
            disabled={busy}
          />
        ) : (
          <p className="fine">Nothing to swap yet.</p>
        )}
        {from && (
          <>
            <AmountBox
              key={assetOpt(from).key}
              autoFocus={openFocus}
              value={amountIn}
              onChange={setAmountIn}
              symbol={from.symbol}
              decimals={from.decimals}
              price={from.price}
              onMax={max}
              disabled={busy}
              right={<>You have <Proven a={from}>{b => (b.usd ? usd(b.usd) : `${fmtAmount(b.formatted)} ${b.symbol}`)}</Proven></>}
            />
            {tooMuch && <span className="err">More than you have</span>}
          </>
        )}
      </div>

      <div className="field">
        <label>To</label>
        <div className="pair">
          <ChainSelect value={toChain} onChange={setToChain} disabled={busy} />
          <Select
            value={to ? { ...tokenOpt(to), right: undefined } : null}
            options={toOptions.map(tokenOpt)}
            onPick={k => setTo(toOptions.find(t => t.address === k) ?? null)}
            placeholder="Coin"
            search={{ onQuery: setQuery, busy: searching, placeholder: "Search any coin, or paste its address" }}
            custom={{ label: "Custom: paste a contract address", placeholder: `Coin's contract on ${toName}` /* plain text: a placeholder takes no logo */, onCustom: customTo }}
            disabled={busy}
          />
        </div>
        {unknownTo && to && (
          <span className="fine">
            Anyone can make a coin called {to.symbol}. This one is{" "}
            <Eject href={explorerAddress(to.chainId, to.address) ?? ""}>
              <Who flat plain address={to.address} size={16} />
            </Eject>
            {"liquidityUsd" in to && (to as Found).liquidityUsd ? ` · ${compactUsd((to as Found).liquidityUsd!)} in its pools` : ""}.
          </span>
        )}
      </div>

      {from && (
        // always the same rows, so nothing below jumps while a price loads: blanks until there's a route
        <div className={`card confirm${route ? "" : " pending"}`}>
          <div className="stack" style={{ gap: 4, paddingBottom: 8 }}>
            {ran && route && fee && from && to ? (
              <WhatItDoes quiet chainId={chainId} safe={account.address} calls={[...swapCalls(route), ...feeCalls(fee, feeToken)]} same={`${from.asset}|${to.address}|${amountIn}`} else={quoted} />
            ) : route ? (
              quoted
            ) : (
              <span className="fine">—</span>
            )}
          </div>
          <div className="line">
            <span>At least</span>
            <span>{route ? outFmt(route, route.toAmountMin) : "—"}</span>
          </div>
          {!!to && tokenOf(from).chainId !== to.chainId && (
            <div className="line">
              <span>Arrives</span>
              <span>
                {route ? <>on <Net chainId={toChain} /> in ~{route.seconds < 90 ? `${route.seconds} s` : `${Math.round(route.seconds / 60)} min`}</> : "—"}
              </span>
            </div>
          )}
          <div className="line">
            <span>Via</span>
            <span className="via">
              {route ? (
                <>
                  {route.via === "uniswap" ? "Uniswap" : route.via === "cow" ? "CoW" : `LI.FI · ${route.tool}`}
                  {other && <span className="fine"> (beat {other.via === "uniswap" ? "Uniswap" : "LI.FI"})</span>}
                  {route.via === "lifi" && isLocal() && <span className="fine"> (sees your wallet)</span>}
                </>
              ) : (
                "—"
              )}
            </span>
          </div>
          <div className="line">
            <span>Price + fees</span>
            {route && lost !== null ? (
              <span className={lost > 0.02 ? "err" : ""}>{lost <= 0 ? "none" : `${(lost * 100).toFixed(2)}%`}</span>
            ) : (
              <span>—</span>
            )}
          </div>
          {!itself && (
            <div className="line">
              <span>Fee</span>
              <span>{route ? feeLabel : "—"}</span>
            </div>
          )}
          <div className="line">
            <span>Signed by</span>
            {itself ? <span>Browser wallet</span> : <SignerChoice options={options} value={signers} onChange={setChosen} disabled={busy} label={st && signers.length ? signerLabel(account, st, signers) : undefined} note={st ? queueNote(st, account) : undefined} />}
          </div>
          {!st?.deployed && !itself && (
            <div className="line">
              <span>First one here</span>
              <span className="fine">sets up your wallet on <Net chainId={chainId} /></span>
            </div>
          )}
          {!route && (
            <p className="fine center status">
              {tooMuch || !to || base === null || base <= 0n
                ? ""
                : quoting
                  ? "Finding the best price…"
                  : routes
                    ? `No route for this swap.${routes.lifiErr ? ` (${routes.lifiErr})` : ""}`
                    : "Finding the best price…"}
            </p>
          )}
          {/* a price across networks can take 15 s: a wait that long gets a bar */}
          {!route && !tooMuch && to && base !== null && base > 0n && (quoting || !routes) && <TimedBar key={`${base}|${toChain}`} ms={toChain === chainId ? 6000 : 15000} />}
        </div>
      )}

      {needsComputer && !itself && <p className="err">Swaps on this wallet need a signer on your computer. Open Instant Wallet there.</p>}
      {feeShort && feeCoinIn && <p className="err">Not enough {feeToken === "usdc" ? "USDC" : nativeSymbol(chainId)} on <Net chainId={chainId} /> for this plus the fee.</p>}
      {feeShort && !feeCoinIn && <p className="err">No {feeCoinNames(chainId)} on <Net chainId={chainId} /> for the fee. Swap to one: the fee comes out of it.</p>}
      {error && <ErrorLine text={error} />}
      {itself ? (
        <MineGo address={account.address} chainId={chainId} busy={busy ? stageLabel(stage) : undefined} disabled={!ready} onGo={() => swap()} onError={setError} />
      ) : (
        <button className="btn btn-green wide go-swap" onClick={() => swap()} disabled={busy || !ready}>
          {busy ? stageLabel(stage) : "Sign to swap"}
        </button>
      )}
      {!busy && canSelf && st?.deployed && route && route.via !== "cow" && !needsComputer && !quoting && !fee?.self && (
        <FromMine onClick={() => swap(true)} />
      )}
      <Progress stage={stage} chainId={chainId} hash={hash} {...(route?.via === "cow" ? { seconds: 20, waiting: "Waiting for CoW to fill it." } : {})} />
    </div>
  );
}
