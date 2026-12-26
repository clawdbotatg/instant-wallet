"use client";

/* eslint-disable @next/next/no-img-element */
import { useCallback, useEffect, useRef, useState } from "react";
import { type Address, getAddress, isAddress } from "viem";
import { CHAINS, chainById } from "@/lib/chains";
import { amount, compactUsd, short, usd, nameIn } from "@/lib/format";
import { coinKey, dayAgo, dayAgoKept } from "@/lib/price";
import { type ChainState, type SafeAccount, loadStatesWas, saveStatesWas, signerGroups, forgetKnown, hasPasskey, knownAccounts, loadAccount, loadWalletName, readAll, saveAccount, saveWalletName, watchAccount, watchWith, wedgieSigners } from "@/lib/safe/state";
import { type Asset, type Portfolio, keepLate } from "@/lib/types";
import { loadHidden, loadPortfolio, loadShown, saveHidden, savePortfolio, saveShown } from "@/lib/store";
import { dropOtherBudgetsCalls } from "@/lib/safe/core";
import { type Prepared, Shared, canSign, finishOwners, ownerSigners, prepareOwners } from "@/lib/safe/send";
import { connectHot, hotAvailable, hotHas } from "@/lib/safe/hot";
import { Wedgie, wedgieSupported } from "@/lib/safe/wedgie";
import { friendly } from "@/lib/friendly";
import { AppsIcon, BioSigner, ChainIcon, Net, BuyIcon, GearIcon, SendIcon, SendScanIcon, Change, Fold, Proven, ProvenMark, provenCoin, Sheet, sheetOpen, TokenIcon, TrashIcon, CopyLink, SiteRow, Who, named, useName, useToast } from "../bits";
import { see, useProven } from "@/lib/safe/proven";
import { Receive } from "../Receive";
import { onSending, sendingNow } from "@/lib/safe/sending";
import { Buy } from "./Buy";
import { Keys } from "./Keys";
import { Share } from "./Share";
import { AddonAlert, RecoveryAlert, RecoveryCheck } from "./RecoveryAlert";
import { Recover } from "./Recover";
import { type Party, partyWallets, recoveryParties, viaFor } from "@/lib/safe/recover";
import { SafeSend } from "./SafeSend";
import { SendAll } from "./SendAll";
import { Revoke } from "./Revoke";
import { SafeSwap } from "./SafeSwap";
import { AppFrame, AppList } from "./Apps";
import { ChainRepeat } from "./Repeat";
import { type AppEntry, APPS, withName } from "@/lib/apps";
import { type Confirm, SafeWelcome, signIn } from "./SafeWelcome";
import { ErrorLine, WedgieIcon, WedgieProgress } from "./WedgieButton";
import { Progress, useSendProgress } from "./Progress";
import { TxPage } from "./TxPage";
import { WaitingCards } from "./Waiting";
import { OnchainCard } from "./Cards";
import { Activity, type Just } from "./Activity";
import { SafeConnectLayer } from "./SafeConnect";
import { AndroidWidget } from "./AndroidWidget";
import { NftGrid } from "./Nfts";
import { PositionList } from "./Positions";
import { stashedCode } from "@/lib/dropClient";
import { renamePasskey } from "@/lib/passkey";
import { pullWalletName, pushWalletName } from "@/lib/walletName";
import { claimName } from "@/lib/nameClaim";
import { labelIn, ourLabel } from "@/lib/names";
import { disconnect } from "@/lib/walletconnect";
import type { Session } from "../WalletConnect";
import { useFeatures } from "@/lib/features";


/** JSON.stringify's replacer for a chain's state (it has bigints). */
const big = (_: string, v: unknown) => (typeof v === "bigint" ? `${v}n` : v);

// ?open=send|receive|swap, read as the page loads: the address bar turns into the wallet's own link soon after
let openAt: string | null = null;
if (typeof window !== "undefined") {
  try {
    openAt = new URLSearchParams(location.search).get("open");
  } catch {}
}

type View = { kind: "home" } | { kind: "send"; asset?: Asset; amount?: string; to?: string; scanned?: string; chart?: boolean } | { kind: "swap"; fund?: number; asset?: Asset; amount?: string; to?: string; chart?: boolean } | { kind: "apps" } | { kind: "receive" } | { kind: "buy" } | { kind: "keys" } | { kind: "share"; chainId: number } | { kind: "sendAll" } | { kind: "recover" } | { kind: "tx"; chainId: number; safe: Address; code: string };

/** Instant Wallet on a Safe: a big balance, Buy / Apps, the connected sites above the coins, the address pill opens Receive, settings bottom left (signatures needed / signers; the wedgie lives in there), a send button on each asset, a green send button that opens on the scanner (addresses, claim cards, WalletConnect QRs). */
export function SafeApp({ link, watch: watchAt }: { link?: string; watch?: string } = {}) {
  const [account, setAccountState] = useState<SafeAccount | null | undefined>(undefined);
  const features = useFeatures(); // a part this server has no key for is hidden, not broken
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [fresh, setFresh] = useState(false); // false while portfolio is last open's, saved
  const [states, setStates] = useState<ChainState[]>([]);
  const [view, setView] = useState<View>({ kind: "home" });
  const [app, setApp] = useState<AppEntry | null>(null); // a Safe App open full screen (components/safe/Apps.tsx)
  const [showUsd, setShowUsdState] = useState(true);
  useEffect(() => {
    try { if (localStorage.getItem("iw:private") === "1") setShowUsdState(false); } catch {}
  }, []);
  const setShowUsd = (v: boolean) => {
    setShowUsdState(v);
    try { localStorage.setItem("iw:private", v ? "0" : "1"); } catch {}
  };
  const [toast, setToast] = useToast();
  const [dropReady, setDropReady] = useState<Prepared | null>(null);
  const dropping = useRef(false);
  const dropBar = useSendProgress();
  const [hidden, setHiddenState] = useState<string[]>([]);
  const [shown, setShownState] = useState<string[]>([]);
  const [showHidden, setShowHidden] = useState(false); // the hidden tokens, under the coin list
  const [sites, setSites] = useState<Session[]>([]); // WalletConnect sites connected to this wallet
  const [waiting, setWaiting] = useState(0); // transactions waiting for signatures
  const [posUsd, setPosUsd] = useState<number | null>(null); // DeFi positions, added to the big total (null: loading)
  const [receipts, setReceipts] = useState<string[]>([]); // "chainId:address" of tokens a position stands for (aBasUSDC): not shown or counted as coins
  const [dropCode, setDropCode] = useState<string | null>(null); // a drop code scanned before this wallet existed
  useEffect(() => setDropCode(stashedCode()), []);

  useEffect(() => {
    // /0x… or /name.eth: that wallet (PayLink hands it here; the welcome's Watch a wallet goes there). One of this
    // browser's own opens as itself. Any other is never saved; what this browser can sign for it is worked out
    // below, once its signers are read. The old ?watch= still works (and takes a name that isn't .eth).
    const w = watchAt ?? nameIn(new URLSearchParams(window.location.search).get("watch") ?? "");
    // one of this browser's own wallets by its name: on screen at once, no wait for the name to be looked up
    const quick = w && !isAddress(w) ? urlNames()[w.toLowerCase()] : undefined;
    const known = quick && knownAccounts().find(k => k.address.toLowerCase() === quick.toLowerCase());
    const open = (addr: string) => {
      const cur = loadAccount();
      const mine = [...(cur ? [cur] : []), ...knownAccounts()].find(k => k.address.toLowerCase() === addr.toLowerCase());
      if (mine && mine !== cur) saveAccount(mine); // its own link opens it, the same as Switch account
      setAccountState(mine ?? watchAccount(getAddress(addr)));
    };
    const none = () => setAccountState(loadAccount()); // no such name: your own wallet (the address bar follows it)
    if (w && isAddress(w)) open(w);
    else if (known) open(known.address);
    else if (w?.includes("."))
      fetch(`/api/ens?name=${encodeURIComponent(w)}`)
        .then(r => r.json())
        .then(j => (j?.address && isAddress(j.address) ? open(j.address) : none()))
        .catch(none);
    else none();
    setHiddenState(loadHidden());
    setShownState(loadShown());
  }, []);
  const setHidden = (h: string[]) => {
    saveHidden(h);
    setHiddenState(h);
  };
  const setShown = (h: string[]) => {
    saveShown(h);
    setShownState(h);
  };
  // (signing out or opening another wallet leaves a watched one: the address bar follows the open wallet, below)
  const setAccount = (a: SafeAccount | null) => {
    saveAccount(a);
    setAccountState(a);
    if (a) setSwitchConfirm(null);
  };
  // the address page's Switch account goes straight to the passkey prompt
  // (a recovered one asks first, on the sign-in screen). Picking one reloads the page, so nothing of the old
  // wallet (a balance read still in flight, its sites, its name) can land on the new one.
  const [switchConfirm, setSwitchConfirm] = useState<Confirm | null>(null);
  const [switching, setSwitching] = useState(false); // covers the old wallet from the passkey prompt to the reload
  const openAccount = (a: SafeAccount) => {
    saveAccount(a);
    window.location.assign("/"); // not a reload: the address bar names the last wallet (it follows the open one)
  };
  const anotherPasskey = async () => {
    setSwitching(true);
    try {
      const r = await signIn();
      if (!("confirm" in r)) return openAccount(r.account);
      setSwitching(false);
      setPortfolio(null);
      setStates([]);
      setPosUsd(null);
      setView({ kind: "home" });
      setSwitchConfirm(r.confirm);
      setAccount(null);
    } catch (e: any) {
      setSwitching(false);
      setToast(friendly(e));
    }
  };

  // A Safe opened by its address (Austin 11-23: any Safe works here): which of its signers does this browser hold?
  // One of its passkeys, then a browser wallet already connected (asked quietly, no popup). Found: it works like
  // your own. Not found: Connect, on Home (as on a tx page’s signer rows).
  useEffect(() => {
    if (!account?.watch || !states.length || canSign(account, states)) return;
    const on = states.filter(s => s.deployed);
    const k = knownAccounts().find(k => on.some(s => s.owners.some(o => o.toLowerCase() === k.burnerSigner.toLowerCase())));
    if (k) return setAccountState(watchWith(k, account.address));
    // (not dropped when the wallet is read again meanwhile: an unchanged read doesn't run this a second time)
    const safe = account.address;
    (async () => {
      for (const o of [...new Set(on.flatMap(s => s.wallets))])
        if (await hotHas(o).catch(() => false)) return setAccountState(a => (a?.watch && !a.me && a.address === safe ? { ...a, me: o } : a));
    })();
  }, [account, states]);
  // Recover this wallet (Austin 11-23): this browser holds one of its recovery addresses (one of its own wallets, a
  // browser wallet already connected, or a signer of a Safe that is one: the DAO), or came by the owner's recovery
  // link (?recover=<their new signer>). Home gets one red button.
  const [parties, setParties] = useState<Party[]>([]);
  const [recVia, setRecVia] = useState(false);
  const [recoverTo, setRecoverTo] = useState<string | null>(null);
  useEffect(() => setRecoverTo(new URLSearchParams(window.location.search).get("recover")), []);
  useEffect(() => {
    if (!account?.watch || !states.length) return (setParties([]), setRecVia(false));
    let live = true;
    (async () => {
      const ps = await recoveryParties(states);
      if (!live) return;
      setParties(old => (JSON.stringify(old, big) === JSON.stringify(ps, big) ? old : ps));
      const vs = await Promise.all(ps.map(viaFor));
      if (live) setRecVia(vs.some(Boolean));
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [account, states]);
  const [connecting, setConnecting] = useState(false);
  const [connectErr, setConnectErr] = useState<string | null>(null);
  const connect = (how: "wallet" | "wedgie") => async () => {
    if (!account || connecting) return;
    setConnecting(true);
    setConnectErr(null);
    try {
      const on = states.filter(s => s.deployed);
      if (how === "wallet") {
        // (or one that holds a recovery address: Home then has Recover this wallet)
        const me = await connectHot([...new Set([...on.flatMap(s => s.wallets), ...partyWallets(parties)])]).catch(e => {
          throw /^Switch your wallet/.test(e?.message ?? "") ? new Error("That browser wallet isn't a signer on this wallet. Switch it to one that is.") : e;
        });
        setAccountState({ ...account, me });
      } else {
        const wd = await Wedgie.connect();
        try {
          const key = await wd.key();
          const slots = wedgieSigners(key).map(x => x.toLowerCase());
          if (!on.some(s => s.owners.some(o => slots.includes(o.toLowerCase())))) throw new Error("This wedgie isn't a signer on this wallet.");
          setAccountState({ ...account, wedgie: key });
        } finally {
          await wd.close();
        }
      }
    } catch (e: any) {
      setConnectErr(friendly(e));
    } finally {
      setConnecting(false);
    }
  };
  // this browser has a wallet of its own to go back to (a wallet opened by its address shows the way)
  const [haveOwn, setHaveOwn] = useState(false);
  useEffect(() => setHaveOwn(!!loadAccount()), [account]);

  const same = (a: unknown, b: unknown) => JSON.stringify(a, big) === JSON.stringify(b, big);
  // the balance shows as soon as it lands; the keys read (slower, several calls per network) never holds it up
  const busy = useRef(false);
  // a wallet with hundreds of tokens is only scanned in full every 5 minutes (api/portfolio). When something just
  // happened that can bring a new one (a tx of ours landed, a pull, a sheet closed, back to the tab), the next read
  // asks for the scan now. A flag, not an argument: a read already on its way must not swallow the ask.
  const wantScan = useRef(false);
  // the coins Home draws (not hidden, not a position's receipt): the ones this browser proves (lib/safe/proven.ts)
  const drawn = useRef<(a: Asset) => boolean>(() => true);
  // Every network is read every 30 s (ALL_MS), and at once when the page opens, comes back, is pulled, is touched
  // after sitting idle, a tx of ours lands or the receive code is up. The rounds in between read only the networks
  // the wallet holds coins on (Austin 11-30). The real limit: Alchemy's calls a second on our key; one read of all 14
  // networks is about 30 calls, and every open Home made one every 3 s. Flags, like wantScan.
  const wantAll = useRef(true);
  const lastAll = useRef(0);
  const heldOn = useRef<number[]>([]);
  const loadBalance = useCallback(async (scan?: boolean, all?: boolean) => {
    if (scan) wantScan.current = true;
    if (scan || all) wantAll.current = true;
    if (!account || busy.current) return;
    const full = wantAll.current || Date.now() < fastUntil.current || Date.now() - lastAll.current >= ALL_MS;
    if (!full && !heldOn.current.length) return; // holds nothing anywhere: the 30 s read of everything is the only one
    busy.current = true;
    const scanning = wantScan.current;
    const ask = (scanning ? "&scan=1" : "") + (full ? "" : `&only=${heldOn.current.join(",")}`);
    wantScan.current = false;
    if (full) {
      wantAll.current = false;
      lastAll.current = Date.now();
    }
    // a timeout: iOS can freeze a fetch while the app is in the background (e.g. sending from Rainbow) and never settle
    // it, which held `busy` forever and stopped every later balance read
    const p = await fetch(`/api/portfolio?address=${account.address}${ask}`, { cache: "no-store", signal: AbortSignal.timeout(15_000) })
      .then(r => r.json())
      .catch(() => null)
      .finally(() => (busy.current = false));
    if (p?.assets) {
      // EVERY answer, the same numbers again too: the server saying its number again after a proof disagreed is
      // what makes a strike. This read only, never the saved one; its late networks are left as they were.
      see(account.address, (p.assets as Asset[]).filter(a => drawn.current(a)), p.late);
      setPortfolio(prev => {
        const m = keepLate(p, prev);
        heldOn.current = [...new Set(m.assets.filter(x => x.balance !== "0").map(x => x.chainId))];
        // nothing changed: keep the same object, so Home doesn't draw itself again every round
        // (which networks this round read is not a change)
        if (prev && same({ ...m, late: 0 }, { ...prev, late: 0 })) return prev;
        savePortfolio(account.address, m);
        return m;
      });
      setFresh(true);
    } else {
      // it didn't land: the next round asks for the same again
      if (full) wantAll.current = true;
      if (scanning) wantScan.current = true;
    }
  }, [account]);
  const stAsked = useRef(0);
  const stShownOn = useRef(new Map<number, number>());
  const stOf = useRef<string | undefined>(undefined);
  stOf.current = account?.address;
  // chains the wallet isn't on: the 12 s poll asks them once a minute (`quiet`); every other read asks them all
  const notOn = useRef(new Set<number>());
  useEffect(() => {
    notOn.current = new Set(states.filter(s => !s.deployed).map(s => s.chainId));
  }, [states]);
  useEffect(() => {
    // kept for the next open (it starts from these, below)
    if (account && states.length) saveStatesWas(account.address, states);
  }, [account, states]);
  const loadStates = useCallback(async (quiet?: boolean) => {
    if (!account) return;
    const n = ++stAsked.current;
    const of = account.address;
    // a chain that couldn't be read this time keeps what we last knew of it (readAll leaves it out), in the same order
    const merge = (s: ChainState[]) =>
      setStates(prev => {
        // a chain that reads the same keeps its old object, and all the same keeps the old list: nothing draws again
        const all = [...s.map(x => prev.find(p => p.chainId === x.chainId && same(p, x)) ?? x), ...prev.filter(p => !s.some(x => x.chainId === p.chainId))];
        const next = CHAINS.map(c => all.find(x => x.chainId === c.id)).filter((x): x is ChainState => !!x);
        return next.length === prev.length && next.every((x, i) => x === prev[i]) ? prev : next;
      });
    // each network is shown the moment it answers (Austin 11-30: one slow node held up every network's signers);
    // an older read of a network that lands after a newer one is dropped, and so is one for a wallet since closed
    const each = (x: ChainState) => {
      if (stOf.current !== of || n < (stShownOn.current.get(x.chainId) ?? 0)) return;
      stShownOn.current.set(x.chainId, n);
      merge([x]);
    };
    await readAll(account, quiet === true ? notOn.current : undefined, each).catch(() => null);
  }, [account]);
  const pollStates = useCallback(() => void loadStates(), [loadStates]);
  const fastUntil = useRef(0);
  // money that came in while the receive code is up: shown on it, gone when it closes
  const [got, setGot] = useState<Just[]>([]);
  const receiving = useRef(false);
  useEffect(() => {
    receiving.current = view.kind === "receive";
    fastUntil.current = view.kind === "receive" ? Date.now() + 180_000 : 0;
    setGot([]);
  }, [view.kind]);
  // Activity reads the chain again on every refresh (a sheet closed, a pull, back to the app), not just once
  const [actTick, setActTick] = useState(0);
  const refresh = useCallback(async () => {
    setActTick(n => n + 1);
    await Promise.all([loadBalance(true), loadStates()]);
  }, [loadBalance, loadStates]);
  // a tx of ours landed (a swap into a coin the wallet never held): scan now, and once more after the indexer has it
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = onSending(landed => {
      if (!landed) return;
      loadBalance(true);
      loadStates(); // the wallet's number too: with the old one, a tx that just ran came back as waiting
      clearTimeout(t);
      t = setTimeout(() => loadBalance(true), 20_000);
    });
    return () => {
      off();
      clearTimeout(t);
    };
  }, [loadBalance, loadStates]);

  useEffect(() => {
    if (!account) return;
    // last open's balance at once, the fresh one replaces it when it lands
    setPortfolio(loadPortfolio(account.address));
    // every network as it was last open, at once; each one's fresh read replaces it (loadStates)
    setStates(prev => (prev.length ? prev : loadStatesWas(account.address)));
    setFresh(false);
    refresh();
    // balance every 5 s on the networks the wallet holds coins on, every 30 s on all of them (every second while the receive code is up, its first 3 minutes: someone is paying you now),
    // keys every 12 s (a chain the wallet isn't on: every fifth time); nothing while the tab is hidden.
    // Left alone on Home for a minute (no touch, key or scroll, nothing open, nothing on its way): balance every 10 s,
    // keys once a minute. The first touch reads both at once and it's quick again.
    let n = 0;
    let q = 0;
    let touched = Date.now();
    const idle = () => Date.now() - touched > 60_000 && !receiving.current && !sheetOpen() && !sendingNow().length;
    const touch = () => {
      const was = idle();
      touched = Date.now();
      if (was && !document.hidden) {
        loadBalance(false, true);
        loadStates(true);
      }
    };
    const TOUCH = ["pointerdown", "keydown", "wheel", "touchmove"] as const;
    TOUCH.forEach(e => window.addEventListener(e, touch, { passive: true, capture: true }));
    const b = setInterval(() => document.hidden || ((Date.now() < fastUntil.current || ++n % (idle() ? 10 : 5) === 0) && loadBalance()), 1_000);
    const k = setInterval(() => document.hidden || (++q % 5 !== 0 && idle()) || loadStates(q % 5 !== 0), 12_000);
    // back from another app: read now, don't wait for the next tick; and a newer deploy loads itself (a phone left
    // open ran old code for hours: nothing else ever reloads it), only on Home with nothing open or being sent
    const back = () => {
      if (document.hidden) return;
      refresh();
      if (sheetOpen() || sendingNow().length) return;
      fetch("/api/version", { cache: "no-store" })
        .then(r => r.json())
        .then(live => live?.build && process.env.NEXT_PUBLIC_BUILD && live.build !== process.env.NEXT_PUBLIC_BUILD && !sheetOpen() && !sendingNow().length && window.location.reload())
        .catch(() => {});
    };
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(b);
      clearInterval(k);
      TOUCH.forEach(e => window.removeEventListener(e, touch, { capture: true }));
      document.removeEventListener("visibilitychange", back);
    };
  }, [account, refresh, loadBalance, loadStates]);

  // the wallet's name is ONE name, the one on screen (Austin 11-12, docs/NAMES.md): its own ENS name, else its
  // alice.inst.eth name, else the private name it was given before public names (retired: shown, never set), else
  // no name at all: it shows as its address, and the pencil says "Add a name" (Austin 11-12: no made-up name).
  // The pencil edits the inst.eth name only, and is gone once the wallet has an ENS name of its own.
  const [customName, setCustomName] = useState<string | null>(null);
  // synced across the passkey's devices (lib/walletName.ts): theirs wins; one saved before sync goes up
  useEffect(() => {
    setCustomName(account ? loadWalletName(account.address) : null);
    if (!account || account.watch || !hasPasskey(account)) return;
    let live = true;
    pullWalletName(account.credentialId, account.address).then(n => {
      if (!live) return;
      const mine = loadWalletName(account.address);
      if (n === undefined) {
        if (mine) pushWalletName(account.credentialId, account.address, mine);
        return;
      }
      saveWalletName(account.address, n);
      setCustomName(n);
    });
    return () => {
      live = false;
    };
  }, [account]);
  // its inst.eth name: read once, and set at once by a claim (every <Who> learns it from /api/ens a beat later)
  const [instName, setInstName] = useState<string | null>(null);
  useEffect(() => {
    setInstName(null);
    if (!account) return;
    let live = true;
    fetch(`/api/names?address=${account.address}`)
      .then(r => r.json())
      .then(j => live && setInstName(j?.name ?? null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [account]);
  const claim = async (label: string) => {
    if (!account) return;
    const j = await claimName(account, label);
    setInstName(j.name);
    setToast(`${j.name} is yours`);
    window.dispatchEvent(new CustomEvent("iws:landed", { detail: account.address })); // every <Who> of this wallet reads its name again
  };
  // the passkey's name in the password manager tracks the wallet: "atg.eth · ~$50". Every
  // rename can pop a system notification, so the balance is rough (two digits: ~$57, ~$1.2k) and sticky: it only moves
  // when the real one is more than 15% off it (Austin 11-12; it was halves or doubles). The last name sent is saved, so a
  // reload doesn't rename again.
  const namedKey = account ? `iws.passkeyName.${account.credentialId}` : "";
  const roughRef = useRef<number | null>(null);
  useEffect(() => {
    roughRef.current = null;
    try {
      roughRef.current = JSON.parse(localStorage.getItem(namedKey) || "null")?.rough ?? null;
    } catch {}
  }, [namedKey]);
  const isReceipt = (a: Asset) => receipts.includes(`${a.chainId}:${a.asset}`.toLowerCase());
  const receiptUsd = (portfolio?.assets ?? []).filter(isReceipt).reduce((t, a) => t + (a.usd ?? 0), 0);
  // a coin this browser proved wrong counts in the total at its proven number, not the server's
  const pv = useProven(null, undefined);
  const provenFix = (portfolio?.assets ?? []).reduce((t, a) => (pv.state(a) === "wrong" ? t + (provenCoin(a, pv.proven(a)).usd ?? 0) - (a.usd ?? 0) : t), 0);
  const total = portfolio ? (portfolio.totalUsd ?? 0) + provenFix - receiptUsd + (posUsd ?? 0) : null;
  const rough = total === null ? null : stickyRough(total, roughRef.current);
  roughRef.current = rough ?? roughRef.current;
  const [ens, setEns] = useState<string | null | undefined>(undefined);
  // the top-right pill shows the ENS name over the address; re-read when a tx lands (an ENS app tx sets it)
  const { name: ensName } = useName(account?.address);
  // an ENS name of its own comes first; a name just claimed shows before the lookup catches up
  const ownEns = ensName && !ourLabel(ensName) ? ensName : null;
  const publicName = ownEns ?? instName ?? ensName;
  const title = publicName ?? customName;
  // the address bar is the open wallet: /0x… at once, /name.eth once its name is known (Austin 11-23). A link to it
  // opens the same wallet anywhere. No wallet (the sign-in screen): back to /.
  const urlName = publicName && /\.eth$/i.test(publicName) ? publicName : null;
  useEffect(() => {
    if (account === undefined) return;
    const path = account ? `/${urlName ?? account.address}` : "/";
    if (decodeURIComponent(window.location.pathname) !== path || window.location.search) window.history.replaceState(null, "", path);
    if (account && urlName && !account.watch) rememberUrlName(urlName, account.address);
  }, [account, urlName]);
  useEffect(() => {
    if (!account) return;
    setEns(undefined);
    // the same read as the pill's useName above: one request, not two
    let live = true; // a late answer for the last wallet never lands on this one
    named(account.address).then(v => live && setEns(v?.name ?? null));
    return () => {
      live = false;
    };
  }, [account]);
  useEffect(() => {
    if (!account || account.watch || !hasPasskey(account) || !fresh || posUsd === null || rough === null || ens === undefined) return;
    let last: { name: string } | null = null;
    try {
      last = JSON.parse(localStorage.getItem(namedKey) || "null");
    } catch {}
    // the passkey is named after the name on screen and nothing else: a public name stands alone, an old
    // private one gets the address, and a wallet with no name is its address
    const pub = ens && !ourLabel(ens) ? ens : (instName ?? ens);
    const name = pub ? `${pub} · ~${compactUsd(rough)}` : `${customName ? `${customName} · ` : ""}${short(account.address)} · ~${compactUsd(rough)}`; // plain text: the passkey's name in the phone's own list
    if (name === last?.name) return;
    // sent only when the name changed. Every way into a wallet reloads the page, so the name and balance here are
    // this wallet's own (Austin 11-12: a new passkey once got the last wallet's name)
    renamePasskey(account.credentialId, name).then(ok => {
      if (!ok) return;
      try {
        localStorage.setItem(namedKey, JSON.stringify({ name, rough }));
      } catch {}
    });
  }, [account, namedKey, fresh, posUsd, rough, customName, ens, instName]);

  // the iOS app's pull-down: a newer deploy reloads the whole page; otherwise reload the balance now, with the
  // spinner beside it for at least a beat
  const [pulling, setPulling] = useState(false);
  const pullBusy = useRef(false);
  useEffect(() => {
    const pull = async () => {
      if (pullBusy.current || sheetOpen()) return; // a pull while one is loading, or under a sheet, does nothing
      pullBusy.current = true;
      setPulling(true);
      const live = await fetch("/api/version", { cache: "no-store" })
        .then(r => r.json())
        .catch(() => null);
      if (live?.build && live.build !== process.env.NEXT_PUBLIC_BUILD) return window.location.reload();
      await Promise.all([refresh(), new Promise(r => setTimeout(r, 800))]);
      pullBusy.current = false;
      setPulling(false);
    };
    window.addEventListener("instantwallet:refresh", pull);
    return () => window.removeEventListener("instantwallet:refresh", pull);
  }, [refresh]);

  // a payment request link (/[...link]): Send opens on it once the balance is known, so it can pick the token
  const [pendingLink, setPendingLink] = useState(link);
  useEffect(() => {
    if (!pendingLink || !account || !portfolio || account.watch) return;
    setView({ kind: "send", scanned: pendingLink });
    setPendingLink(undefined);
  }, [pendingLink, account, portfolio]);

  // the iOS app holds its logo until the balance is on screen (or there's no wallet yet); in a browser this does nothing
  useEffect(() => {
    if (account === null || portfolio) (window as any).webkit?.messageHandlers?.ready?.postMessage(true);
  }, [account, portfolio]);

  // a tap on one of the iOS app's widgets (the receive QR, the Send / Receive / Swap buttons) opens that screen:
  // the app sends this once the wallet is up. Send and Swap only on this phone's own wallet.
  useEffect(() => {
    const on = (e: Event) => {
      const k = (e as CustomEvent).detail;
      if (!account) return;
      if (k === "receive") setView({ kind: "receive" });
      else if ((k === "send" || k === "swap") && !account.watch) setView({ kind: k });
      else return;
      e.preventDefault(); // tells the app the screen opened (it asks once more after a reload if not)
    };
    window.addEventListener("instantwallet:open", on);
    return () => window.removeEventListener("instantwallet:open", on);
  }, [account]);

  // the Android app's widget has Send, Receive and Swap too: it opens the page with ?open=<screen>. Once, when the
  // wallet is up (Send and Swap pick a coin, so they wait for the balance). Send and Swap only on its own wallet.
  useEffect(() => {
    if (!openAt || !account) return;
    if (openAt === "receive") setView({ kind: "receive" });
    else if ((openAt === "send" || openAt === "swap") && !account.watch) {
      if (!portfolio) return;
      setView({ kind: openAt });
    }
    openAt = null;
  }, [account, portfolio]);

  // the iOS app's home screen widgets (balance, graph, the receive QR) need to know which wallet is this phone's.
  // Only its own wallet, never one opened by its address. null: no wallet here, the widgets go blank.
  useEffect(() => {
    if (account === undefined || account?.watch) return;
    (window as any).webkit?.messageHandlers?.wallet?.postMessage(account ? { address: account.address, name: ensName ?? null } : null);
  }, [account, ensName]);

  // a transaction that needs more signatures opens here, over the wallet (lib/safe/share.ts openTx), not as a new page
  useEffect(() => {
    const on = (e: Event) => {
      e.preventDefault();
      setView({ kind: "tx", ...(e as CustomEvent).detail });
    };
    window.addEventListener("iw:tx", on);
    // a tx page's "Go to #N first" when #N isn't in the queue: Home, where the waiting ones are listed
    const home = (e: Event) => {
      e.preventDefault();
      setView({ kind: "home" });
    };
    window.addEventListener("iw:home", home);
    return () => {
      window.removeEventListener("iw:tx", on);
      window.removeEventListener("iw:home", home);
    };
  }, []);
  // each row's price 24 hours ago (its move is today's price against it), for its biggest 30 coins with a price. Asked again every 5 minutes, and
  // only for coins the device has nothing that fresh for: the price server keeps a coin's day that long (Alchemy gives
  // one coin's history per call), so sooner is the same answer.
  const [dayWas, setDayWas] = useState<Record<string, number>>({});
  useEffect(() => setDayWas(was => ({ ...dayAgoKept(), ...was })), []); // what this device kept, at once
  const moving = (portfolio?.assets ?? []).filter(a => a.price && (a.usd ?? 0) >= 0.02).slice(0, 30).map(coinKey).join(",");
  const changeRound = Math.floor(Date.now() / 300_000);
  useEffect(() => {
    if (!moving) return;
    let gone = false;
    void dayAgo(moving.split(",").map(c => ({ chainId: Number(c.split(":")[0]), asset: c.split(":")[1] }))).then(c => !gone && setDayWas(was => ({ ...was, ...c })));
    return () => void (gone = true);
  }, [moving, changeRound]);
  if (account === undefined) return null;
  // a wallet opened from the sign-in screen reloads too (Austin 11-12): this page may still hold the last wallet's
  // name and balance, and one render of those would go into the new passkey's name
  if (!account) return <SafeWelcome onReady={openAccount} initialConfirm={switchConfirm} />;

  const keyOf = (a: Asset) => `${a.chainId}:${a.asset}`.toLowerCase();
  const held = (portfolio?.assets ?? []).filter(a => BigInt(a.balance) > 0n && !isReceipt(a));
  const isCore = (a: Asset) => a.asset === "0x0000000000000000000000000000000000000000" || a.asset.toLowerCase() === chainById(a.chainId)?.usdc?.toLowerCase();
  // under 2¢ (or no price) and not the coin or USDC: almost always airdropped spam, so the send button becomes a trash can that hides it
  const isDust = (a: Asset) => (a.usd ?? 0) < 0.02 && !isCore(a);
  // under a penny or no price: almost always spam, hidden on its own unless the user tapped Show for it (e.g. their own new token)
  const isHidden = (a: Asset) => hidden.includes(keyOf(a)) || ((a.usd ?? 0) < 0.01 && !isCore(a) && !shown.includes(keyOf(a)));
  const assets: Asset[] = held.filter(a => !isHidden(a));
  drawn.current = a => BigInt(a.balance) > 0n && !isReceipt(a) && !isHidden(a);
  const hiddenAssets = held.filter(isHidden);
  const close = () => {
    setView({ kind: "home" });
    refresh();
  };
  const closeApp = () => {
    setApp(null);
    refresh();
  };
  // under the balance: each network's "2 of 4", networks with the same signers stacked together (Austin 11-15: the
  // gear showed one network's number while others had other signers). Only networks with coins on them (all of them
  // was too many); one not set up yet shows what it will be set up as (1 of 1). A watched address: only where it is a
  // Safe on chain, so a plain or 7702 account shows nothing (Austin 11-15). Most money first.
  // A Safe opened by its address with none of its signers found here yet: look, don't touch (no Send, Swap, Apps)
  // until one is connected. A plain address (no Safe anywhere) is its own browser wallet's: each sheet's green
  // button connects it (<MineGo>).
  const isSafe = states.some(s => s.deployed);
  const eth1 = states.find(s => s.chainId === 1);
  const can = account.watch && !states.length ? false : !isSafe || canSign(account, states);
  const signsAs = account.watch && account.me && states.some(s => s.deployed && s.owners.some(o => o.toLowerCase() === account.me!.toLowerCase())) ? account.me : null;
  const groups = signerGroups(states, assets, !!account.watch); // readChain drops a network whose code isn't a Safe: 7702 too
  const feeTokenOn = (chainId: number): "usdc" | "eth" => {
    const usdcAddr = chainById(chainId)?.usdc?.toLowerCase();
    // USDC only when there's plenty for a fee there (Ethereum fees are dollars); else ETH
    const need = chainId === 1 ? 10_000_000n : 1_000_000n;
    const usdcOk = assets.some(a => a.chainId === chainId && a.asset.toLowerCase() === usdcAddr && BigInt(a.balance) >= need);
    const ethOk = assets.some(a => a.chainId === chainId && a.asset === "0x0000000000000000000000000000000000000000" && BigInt(a.balance) > 0n);
    return usdcOk || !ethOk ? "usdc" : "eth";
  };
  // after a recovery, the lost phone still has the burner budget: take it out of Roles (the owners sign)
  async function dropOldBudget(s: ChainState) {
    if (dropping.current) return; // a second tap while it prepares or signs must not do it twice
    dropping.current = true;
    try {
      // one card per network: a tx made ready on another network's card is not this card's (it signed that one)
      const ready = dropReady?.opts.state.chainId === s.chainId ? dropReady : null;
      if (!ready) {
        if (!s.rolesMembers) throw new Error("Couldn't read the daily limit's signers.");
        const calls = dropOtherBudgetsCalls(account!.address, s.rolesMembers, account!.burnerSigner);
        setDropReady(await prepareOwners({ account: account!, state: s, calls, signers: ownerSigners(s, account!), feeToken: feeTokenOn(s.chainId) }));
        return; // the next tap signs (Face ID must start straight from a tap)
      }
      dropBar.watch(ready);
      await finishOwners(ready);
      setDropReady(null);
      setToast("The old phone's daily limit is off");
      refresh();
    } catch (e: any) {
      setDropReady(null); // its page has the sheet now (Shared), or it failed: the next tap gets a fresh fee and number
      if (e instanceof Shared) return;
      setToast(friendly(e));
    } finally {
      dropBar.end();
      dropping.current = false;
    }
  }

  return (
    <>
      <div className="app">
        {account.watch && (haveOwn || (can && isSafe)) && (
          <div className="fine row" style={{ justifyContent: "space-between", gap: 8 }}>
            {haveOwn ? <a href="/">← My wallet</a> : <span />}
            {/* which of its signers this browser holds: what Sign will ask */}
            {can && isSafe && (
              <span className="row" style={{ gap: 6 }}>
                Signs as {signsAs ? <Who flat address={signsAs} /> : hasPasskey(account) ? <BioSigner /> : <><WedgieIcon size={22} /> Wedgie</>}
              </span>
            )}
          </div>
        )}
        <div className="top">
          <div className="brand">
            <img src="/mark-160.png" alt="" height={30} />
            <span>Instant Wallet</span>
          </div>
          <button className="pill me big" onClick={() => setView({ kind: "receive" })}>
            <span style={{ display: "flex", minWidth: 0, maxWidth: "58vw", overflow: "hidden", textAlign: "left" }}>
              <Who address={account.address} size={38} label={title || undefined} />
            </span>
          </button>
        </div>

        {dropCode && !account.watch && (
          <div className="card stack">
            <b>You have money to claim</b>
            <p className="fine">The code {dropCode} is waiting for this wallet.</p>
            <a className="btn btn-green wide" href="/d">Claim it</a>
          </div>
        )}
        {states.filter(s => s.deployed && (s.strangers.length || s.guard)).map(s => <AddonAlert key={`addon${s.chainId}`} safe={account.address} state={s} />)}
        <RecoveryCheck safe={account.address} states={states} onChange={() => setView({ kind: "keys" })} />
        {states.flatMap(s => s.recoveries.filter(r => r.request).map(r => <RecoveryAlert key={`${s.chainId}:${r.module}`} account={account} state={s} rec={r} feeToken={feeTokenOn(s.chainId)} onDone={refresh} />))}
        {states.map(
          s =>
            s.staleBudget &&
            s.owners.some(o => o.toLowerCase() === account.burnerSigner.toLowerCase()) && (
              <div key={`b${s.chainId}`} className="card alert">
                <b>Turn off the old phone&apos;s daily limit</b>
                <p className="fine">
                  On <Net chainId={s.chainId} />, the old phone can still spend the daily limit.
                </p>
                <button className="btn btn-red wide" onClick={() => dropOldBudget(s)}>
                  {dropReady?.opts.state.chainId === s.chainId ? "Sign to turn it off" : "Turn it off"}
                </button>
                {dropReady?.opts.state.chainId === s.chainId && <Progress stage={dropBar.stage} chainId={s.chainId} hash={dropBar.hash} />}
              </div>
            ),
        )}
        {account.recovered && !account.watch && !states.some(s => s.owners.some(o => o.toLowerCase() === account.burnerSigner.toLowerCase())) && (
          <div className="card stack">
            <b>Waiting for recovery</b>
            <p className="fine">
              Send this link to your recovery address. Takes 14 days after they start (the DAO: 7, or 60 with a wedgie).
            </p>
            <span className="fine">
              new signer <Who plain inline size={18} address={account.burnerSigner} />
            </span>
            <CopyLink link={`${window.location.origin}/${account.address}?recover=${account.burnerSigner}`} message="Link copied" label="Copy the recovery link" />
          </div>
        )}

        <div className="card balance">
          <div className="total">
            <div className={fresh ? "big" : "big stale"} onClick={() => setShowUsd(!showUsd)}>
              {portfolio ? (showUsd ? usd(total ?? 0) : "******") : <span className="loading-bar" aria-label="Loading" />}
            </div>
            {portfolio && (!fresh || pulling) && <span className="spinner" aria-label="Updating" />}
            {fresh && !pulling && can && !(account.watch && !isSafe) && assets.length > 0 && (
              <button className="send-all" aria-label="Send everything" onClick={() => setView({ kind: "sendAll" })}>
                <SendIcon size={16} />
              </button>
            )}
          </div>
          {groups.length > 0 && (
            <div className="signer-groups">
              {groups.map(g => (
                <span key={g[0].chainId} className="signer-group" aria-label={`${g.map(s => chainById(s.chainId)?.name).join(", ") /* plain text: a label */}: ${g[0].threshold} of ${g[0].owners.length}`}>
                  <span className="net-stack">
                    {g.map(s => (
                      <ChainIcon key={s.chainId} chainId={s.chainId} size={18} />
                    ))}
                  </span>
                  {g[0].threshold} of {g[0].owners.length}
                </span>
              ))}
            </div>
          )}
          {can ? (
            <div className="actions">
              {/* dollars in is Buy (Austin 12-22: "Deposit" read as sending crypto). No Receive button here (his word): the
                  address pill opens it, and Buy has "Send in crypto instead". No Buy with no
                  Coinbase keys (a copy on your own computer), nor on a wallet opened by its address: Coinbase mints a
                  link for the wallet's own passkey only */}
              {features.deposit && !account.watch && (
                <button className="btn" onClick={() => setView({ kind: "buy" })}>
                  <BuyIcon /> Buy
                </button>
              )}
              <button className="btn" onClick={() => setView({ kind: "apps" })}>
                <AppsIcon /> Apps
              </button>
            </div>
          ) : (
            // one of its signers, to send or sign from here: a browser wallet, or its wedgie
            isSafe && (
              <div className="actions">
                {hotAvailable() && !recVia && (states.some(s => s.wallets.length > 0) || parties.length > 0) && (
                  <button className="btn btn-green" onClick={connect("wallet")} disabled={connecting}>
                    {connecting ? "Connecting…" : "Connect"}
                  </button>
                )}
                {wedgieSupported() && states.some(s => s.wedgieSlots.length > 0) && (
                  <button className="btn" onClick={connect("wedgie")} disabled={connecting}>
                    <WedgieIcon size={34} /> Connect a wedgie
                  </button>
                )}
              </div>
            )
          )}
          {connectErr && <ErrorLine text={connectErr} />}
          {account.watch && parties.length > 0 && (recVia || recoverTo) && (
            <button className="btn btn-red wide" onClick={() => setView({ kind: "recover" })}>
              Recover this wallet
            </button>
          )}
        </div>

        <WaitingCards account={account} states={states} feeTokenOn={feeTokenOn} can={can} onCount={setWaiting} />

        {sites.length > 0 && (
          <div className="card assets sites">
            <b className="sites-head">Connected</b>
            {sites.map(x => (
              <SiteRow key={x.topic} name={x.name} url={x.url} icon={x.icon} onDrop={() => disconnect(x.topic).catch(() => {})} />
            ))}
          </div>
        )}

        {/* one card at a time, and only when nothing else asks for attention here (docs/CARDS.md) */}
        {fresh && can && !account.watch && !ownEns && instName && eth1 && !sites.length && !waiting && !account.recovered && !states.some(s => s.recoveries.some(r => r.request)) && (
          <OnchainCard
            key={`${account.address}${instName}`}
            account={account}
            state={eth1}
            name={instName}
            feeToken={feeTokenOn(1)}
            onApp={() => setApp(withName(APPS.find(a => a.id === "ens")!, instName))}
            funds={assets.filter(a => a.chainId === 1).map(a => `${a.asset}:${a.balance}`).join()}
          />
        )}

        {(!portfolio || assets.length > 0 || hiddenAssets.length > 0) && <div className={portfolio && !fresh ? "card assets stale" : "card assets"}>
          {!portfolio && <div className="loading-bar row" />}
          <Fold count={assets.length} rows>
          {assets.map(a => {
            const Row = isDust(a) || !can ? "div" : "button";
            return (
            <Row key={`${a.chainId}:${a.asset}`} className="asset" {...(isDust(a) || !can ? {} : { "aria-label": `Send ${a.symbol}`, onClick: () => setView({ kind: "send", asset: a, chart: true }) })}>
              <TokenIcon symbol={a.symbol} asset={a.asset} chainId={a.chainId} logo={a.logo} />
              <div className="grow">
                <div className="sym">
                  {a.symbol}
                  {/* the coin's own price, beside its name, small and gray: never the size of what you hold (Austin 12-07) */}
                  {!!a.price && <span className="fine coin-price"> {usd(a.price)} <Change v={dayWas[coinKey(a)] ? a.price / dayWas[coinKey(a)] - 1 : null} /></span>}
                </div>
                <div className="fine">
                  {a.name === a.symbol || a.name === chainById(a.chainId)?.name ? "" : `${a.name} · ` /* POL on Polygon: say Polygon once */}
                  {chainById(a.chainId)?.name /* in the token icon */}
                </div>
              </div>
              <ProvenMark a={a} />
              <Proven a={a} as="div" className="right">
                {b => (
                  <>
                    <div className="sym">{showUsd ? usd(b.usd) : "****"}</div>
                    <div className="fine">{showUsd ? `${amount(b.formatted)} ${b.symbol}` : `**** ${b.symbol}`}</div>
                  </>
                )}
              </Proven>
              {isDust(a) && (
                <button className="btn send-one" aria-label={`Hide ${a.symbol}`} onClick={() => {
                    setHidden([...hidden, keyOf(a)]);
                    setShown(shown.filter(k => k !== keyOf(a)));
                  }}>
                  <TrashIcon />
                </button>
              )}
            </Row>
            );
          })}
          </Fold>
          {hiddenAssets.length > 0 && (
            <button className="hidden-link fine" onClick={() => setShowHidden(!showHidden)}>
              {showHidden ? "Close" : `${hiddenAssets.length} hidden`}
            </button>
          )}
          {showHidden &&
            hiddenAssets.slice(0, 200).map(a => (
              <div key={`${a.chainId}:${a.asset}`} className="asset">
                <TokenIcon symbol={a.symbol} asset={a.asset} chainId={a.chainId} logo={a.logo} />
                <div className="grow">
                  <div className="sym">{a.symbol}</div>
                  <div className="fine">{chainById(a.chainId)?.name /* in the token icon */}</div>
                </div>
                <button
                  className="pill"
                  onClick={() => {
                    setHidden(hidden.filter(k => k !== keyOf(a)));
                    setShown([...shown, keyOf(a)]);
                  }}
                >
                  Show
                </button>
              </div>
            ))}
        </div>}
        <PositionList address={account.address} assets={fresh ? portfolio?.assets : undefined} onTotal={setPosUsd} onReceipts={setReceipts} onOpen={setApp} />
        <NftGrid address={account.address} />
        <Activity safe={account.address} chains={states.filter(s => s.deployed).map(s => s.chainId)} undeployed={states.filter(s => !s.deployed).map(s => s.chainId)} watched={!!account.watch} assets={portfolio?.assets ?? []} late={portfolio?.late} live={fresh} tick={actTick} onIn={j => receiving.current && setGot(g => [...j, ...g])} />
      </div>

      <button className="fab fab-settings" aria-label="Settings" onClick={() => setView({ kind: "keys" })}>
        <GearIcon />
      </button>
      {can && (
        <button className="fab" aria-label="Send or scan" onClick={() => setView({ kind: "send" })}>
          <SendScanIcon />
        </button>
      )}

      {/* the Android app's widget asks which wallet is this phone's: only its own wallet, never a watched one */}
      {!account.watch && view.kind === "home" && <AndroidWidget address={account.address} name={ensName ?? null} />}

      {view.kind !== "home" && (
        <Sheet onClose={close}>
          {view.kind === "send" && <SafeSend account={account} assets={assets} states={states} start={view.asset} amount={view.amount} to={view.to} scanned={view.scanned} chart={view.chart} onSwap={(asset, amount, to) => setView({ kind: "swap", asset, amount, to, chart: view.chart })} onDone={close} />}
          {view.kind === "tx" && <TxPage key={view.code} chainId={view.chainId} safe={view.safe} code={view.code} />}
          {view.kind === "sendAll" && <SendAll account={account} assets={assets} states={states} onDone={close} />}
          {view.kind === "recover" && <Recover account={account} parties={parties} newSigner={recoverTo} onRefresh={refresh} />}
          {view.kind === "apps" && <AppList onOpen={a => (setApp(withName(a, instName)), close())} />}
          {view.kind === "swap" && <SafeSwap account={account} assets={assets} states={states} start={view.asset} amount={view.amount} fund={view.fund} chart={view.chart} onSend={(asset, amount) => setView({ kind: "send", asset, amount, to: view.to ?? "", chart: view.chart })} onDone={close} />}
          {view.kind === "buy" && <Buy account={account} onReceive={() => setView({ kind: "receive" })} onOpened={close} />}
          {view.kind === "receive" && (
            <Receive
              account={account}
              got={got}
              onSeen={() => setGot([])}
              name={title ?? (ens === undefined ? "…" : null)}
              start={instName ? (ourLabel(instName) ?? "") : labelIn(customName ?? "").replace(/^-+|-+$/g, "").slice(0, 32)}
              onClaim={account.watch || ownEns || !features.names ? undefined : claim}
              onSwitch={anotherPasskey}
              onSignOut={() => {
                setAccount(null);
                forgetKnown(account);
                setPortfolio(null);
                setStates([]);
                setView({ kind: "home" });
              }}
            />
          )}
          {view.kind === "share" && <Share account={account} states={states} assets={assets} chainId={view.chainId} onDone={close} />}
          {view.kind === "keys" && (
            <Keys
              account={account}
              states={states}
              assets={assets}
              toast={setToast}
              onAccount={a => setAccount(a)}
              onRefresh={refresh}
              onPoll={pollStates}
              onFund={chainId => setView({ kind: "swap", fund: chainId })}
              onShare={chainId => setView({ kind: "share", chainId })}
            />
          )}
        </Sheet>
      )}
      {app && (
        <AppFrame key={`${app.id}:${app.url ?? ""}:${app.chainId ?? ""}`} app={app} account={account} states={states} onClose={closeApp} need={st => <ChainRepeat key={`${app.needs}:${st.chainId}`} kind={app.needs} account={account} st={st} assets={assets} onRefresh={refresh} onPoll={pollStates} toast={setToast} />}>
          {app.id === "swap" && <SafeSwap account={account} assets={assets} states={states} onDone={closeApp} />}
          {app.id === "revoke" && <Revoke account={account} assets={assets} states={states} bare onDone={closeApp} onRefresh={refresh} onPoll={pollStates} toast={setToast} />}
        </AppFrame>
      )}
      {can && <SafeConnectLayer account={account} states={states} feeTokenOn={feeTokenOn} onSent={refresh} onSessions={setSites} />}
      {toast && <div className="toast">{toast}</div>}
      {switching && (
        <div className="switching">
          <span className="spinner" aria-label="Switching" />
          <p>Switching account…</p>
        </div>
      )}
      <WedgieProgress />
    </>
  );
}

// name in the address bar → the wallet of this browser's it opened (so a reload shows it at once)
const ALL_MS = 30_000; // every network is read this often; in between, only the ones with coins (loadBalance)
const URL_NAMES = "iws.urlNames";
function urlNames(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(URL_NAMES) || "{}");
  } catch {
    return {};
  }
}
function rememberUrlName(name: string, address: string) {
  try {
    const m = urlNames();
    if (m[name.toLowerCase()] !== address) localStorage.setItem(URL_NAMES, JSON.stringify({ ...m, [name.toLowerCase()]: address }));
  } catch {}
}

/** The last rough balance while the real one is within 15% of it (and under $1 for 0), else a new one. */
function stickyRough(total: number, last: number | null): number {
  if (last !== null && (last > 0 ? Math.abs(total - last) <= last * 0.15 : total < 1)) return last;
  return roughUsd(total);
}

/** Two digits: 0, 7, 57, 570, 1200, 57000… */
function roughUsd(v: number): number {
  if (v < 0.5) return 0;
  if (v < 10) return Math.round(v);
  const p = 10 ** (Math.floor(Math.log10(v)) - 1);
  return Math.round(v / p) * p;
}

