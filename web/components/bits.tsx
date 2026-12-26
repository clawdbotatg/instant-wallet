"use client";

import { viaHome } from "@/lib/local";

/* eslint-disable @next/next/no-img-element */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { blo } from "blo";
import QRCode from "qrcode";
import { type Address, formatUnits, getAddress, isAddress } from "viem";
import { CHAINS, chainById } from "@/lib/chains";
import { amount as fmtAmount, short, usd as fmtUsd, addressIn, nameIn, feeWords } from "@/lib/format";
import { movedFrom, nameTyped } from "@/lib/names";
import { parse } from "@/lib/parse";
import { homeOf } from "@/lib/safe/state";
import { connectHot, hotChain, hotDrop, hotName, hotSwitch } from "@/lib/safe/hot";
import { friendly } from "@/lib/friendly";
import { RELAY_FUNDED, offerMine } from "@/lib/safe/relayFund";
import { bio } from "@/lib/passkey";
import { useProven } from "@/lib/safe/proven";
import type { Asset } from "@/lib/types";
import { Scanner } from "./Scanner";

// a screen with more on it than one box: the cursor is in the box when it opens, but not on a phone, where the
// keyboard hides the rest before you've read it; there a tap on the box brings it (Austin 11-17)
export const openFocus = typeof window !== "undefined" && !window.matchMedia("(pointer: coarse)").matches;

export function Band() {
  return (
    <div className="band" aria-hidden>
      <i />
      <i />
      <i />
    </div>
  );
}

export function Blockie({ address, size = 32 }: { address: string; size?: number }) {
  return <img className="blockie" src={blo(address as Address)} width={size} height={size} alt="" />;
}

// ENS names and avatars, kept in this browser a day (a reload paints them at once); a failed read keeps the last one
type Named = { name: string | null; avatar: string | null; at: number };
const NAMES = "iws.ens";
const asked = new Map<string, { p: Promise<Named | null>; at: number }>();
/** One read per address for the whole page: every caller shares it. */
export function named(a: string, chain?: number, fresh = false): Promise<Named | null> {
  const k = `${chain ?? 1}:${a.toLowerCase()}`;
  let kept: Record<string, Named> = {};
  try {
    kept = JSON.parse(localStorage.getItem(NAMES) || "{}");
  } catch {}
  // a name keeps a day; no name only 5 min, as the server keeps it (one may be set, or a descriptor added)
  if (!fresh && kept[k] && Date.now() - kept[k].at < (kept[k].name ? 86_400_000 : 300_000)) return Promise.resolve(kept[k]);
  // the page's own copy goes stale as the kept one does (no name: 5 min), or a name set or added later never shows
  const had = asked.get(k);
  if (fresh || (had && Date.now() - had.at > 300_000)) asked.delete(k);
  if (!asked.has(k))
    asked.set(k, {
      at: Date.now(),
      p:
      // fresh: a new URL, so the CDN's copy is skipped too
      fetch(`/api/ens?address=${a}${chain ? `&chain=${chain}` : ""}${fresh ? `&fresh=${Date.now()}` : ""}`)
        .then(r => (r.ok ? r.json() : Promise.reject()))
        .then(j => {
          const v = { name: j.name ?? null, avatar: j.avatar ?? null, at: Date.now() };
          try {
            const all = { ...JSON.parse(localStorage.getItem(NAMES) || "{}"), [k]: v };
            const keys = Object.keys(all).sort((x, y) => all[y].at - all[x].at);
            for (const x of keys.slice(400)) delete all[x];
            localStorage.setItem(NAMES, JSON.stringify(all));
          } catch {}
          return v;
        })
        .catch(() => {
          asked.delete(k);
          return kept[k] ?? null;
        }),
    });
  return asked.get(k)!.p;
}

/** An address's ENS name and avatar (that chain's name first, e.g. .base.eth), or nulls while unknown / none. */
export function useName(a?: string | null, chain?: number) {
  const [n, setN] = useState<Named | null>(null);
  useEffect(() => {
    let live = true;
    setN(null);
    if (a && isAddress(a)) named(a, chain).then(v => live && setN(v));
    // a tx from this wallet landed (it may have set its ENS name): read it again now and once more in 20 s
    const timers: ReturnType<typeof setTimeout>[] = [];
    const landed = (e: Event) => {
      if (!a || (e as CustomEvent).detail?.toLowerCase?.() !== a.toLowerCase()) return;
      for (const ms of [2000, 20000]) timers.push(setTimeout(() => named(a, chain, true).then(v => live && v && setN(v)), ms));
    };
    window.addEventListener("iws:landed", landed);
    return () => {
      live = false;
      window.removeEventListener("iws:landed", landed);
      timers.forEach(clearTimeout);
    };
  }, [a, chain]);
  // the picture always comes through us, never from its own host (which would see who you look at): an answer
  // kept from before /api/avatar still names the host
  const pic = n?.avatar && n.name && !n.avatar.startsWith("/") ? `/api/avatar?name=${encodeURIComponent(n.name)}` : n?.avatar;
  return { name: n?.name ?? null, avatar: pic ?? null };
}

/**
 * An address, the same everywhere: its ENS avatar (else its blockie), its name over the short address. plain: the
 * blockie only, never an avatar (a wedgie: the picture must match its screen). label: a word over it instead of the
 * name (the name then sits beside the short address). flat: one line at the size of the words around it (a headline,
 * a button, under a QR code): the picture, then the name, else the short address. signer: someone else's passkey is
 * shown as its Instant Wallet (`passkeyHome`); the signer contract that really signs is the small blockie on its corner.
 */
export function Who({ address: given, chain, size = 22, plain, label, link, inline, flat, signer: givenSigner }: { address: string; chain?: number; size?: number; plain?: boolean; label?: string; link?: string; inline?: boolean; flat?: boolean; signer?: string }) {
  // a passkey signer this browser knows the wallet of (an invited signer) is drawn as that wallet, wherever its
  // address turns up: a row, a tx's words, the signing sheet. plain: the address itself, as given.
  const [home, setHome] = useState<string | null>(null);
  useEffect(() => setHome(plain || givenSigner ? null : homeOf(given)), [given, plain, givenSigner]);
  const address = home ?? given;
  const signer = givenSigner ?? (home ? given : undefined);
  const { name, avatar } = useName(plain ? null : address, chain);
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [avatar]);
  const face = avatar && !bad ? (
    <img className="blockie" src={avatar} width={size} height={size} alt="" style={{ objectFit: "cover" }} onError={() => setBad(true)} />
  ) : (
    <Blockie address={address} size={size} />
  );
  const pic = signer ? (
    <span style={{ position: "relative", display: "inline-flex", flex: "none" }} title={`Signs as ${signer}`}>
      {face}
      <span style={{ position: "absolute", right: -5, bottom: -5 }}>
        <Blockie address={signer} size={Math.max(12, Math.round(size * 0.5))} />
      </span>
    </span>
  ) : (
    face
  );
  const top = label ?? name;
  if (flat)
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35em", minWidth: 0, maxWidth: "100%", verticalAlign: "middle", whiteSpace: "nowrap" }}>
        {pic}
        <span className={top ? undefined : "mono"} style={{ overflow: "hidden", textOverflow: "ellipsis", wordBreak: "normal" }}>{top ?? short(address)}</span>
      </span>
    );
  const under = label && name && name !== label ? `${name} · ${short(address)}` : short(address);
  const sub = link && !home ? (
    <a className="mono fine" style={{ fontSize: 12 }} href={link} target="_blank" rel="noopener noreferrer">
      {under} ↗
    </a>
  ) : (
    <span className="mono fine" style={{ fontSize: 12 }}>
      {under}
    </span>
  );
  return (
    <span className="row" style={inline ? { display: "inline-flex", gap: signer ? 9 : 6, minWidth: 0, verticalAlign: "middle" } : { gap: signer ? 11 : 8, minWidth: 0 }}>
      {pic}
      {top || signer ? (
        <span className="stack" style={{ gap: 0, minWidth: 0 }}>
          {top && <span style={{ fontSize: 15, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis" }}>{top}</span>}
          {sub}
          {/* the address that really signs, small: it is what a wedgie's screen and the chain show */}
          {signer && (
            <span className="mono fine" style={{ fontSize: 11 }}>
              signs as {short(signer)}
            </span>
          )}
        </span>
      ) : (
        sub
      )}
    </span>
  );
}

/**
 * A name that points somewhere new since this browser last paid it (lib/names.ts): said in red, with where it was.
 * A name's owner can repoint it, and so could whoever breaks into the server that answers for it.
 */
export function NameMoved({ name, address }: { name: string; address: string }) {
  const [was, setWas] = useState<Address | null>(null);
  useEffect(() => setWas(isAddress(address) ? movedFrom(name, address) : null), [name, address]);
  if (!was) return null;
  return (
    <span className="err">
      Last time {name.toLowerCase()} was <Who flat address={was} />
    </span>
  );
}

/** Words about a transaction: every full address in them drawn as <Who> (blockie, name), never as bare hex. */
export function Words({ text, chain }: { text: string; chain?: number }) {
  const parts = text.split(/(0x[0-9a-fA-F]{40})(?![0-9a-fA-F])/);
  return <>{parts.map((p, i) => (i % 2 ? <Who key={i} address={p} chain={chain} size={18} inline /> : <NetWords key={i} text={p} />))}</>;
}

// "on Base" in an error or a tx's words: the network drawn as <Net> (logo, then name), like everywhere else
const ON_NET = new RegExp(`\\bon (${CHAINS.map(c => c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`);
function NetWords({ text }: { text: string }) {
  const parts = text.split(ON_NET);
  return <>{parts.map((p, i) => (i % 2 ? <span key={i}>on <Net chainId={CHAINS.find(c => c.name === p)!.id} /></span> : p))}</>;
}

/** How long ago, in a few words: "15 sec ago", "10 min ago", "8 hr ago", "3 days ago". Nothing past 30 days: the day says it. */
export function ago(at: string | number | Date, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(at).getTime()) / 1000));
  if (s < 60) return `${s} sec ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} hr ago`;
  const d = Math.floor(s / 86_400);
  return d > 30 ? "" : `${d} day${d === 1 ? "" : "s"} ago`;
}

/**
 * When something happened, wherever a past time shows: the day, then how long ago: "Nov 15 · 10 min ago"
 * (Austin 11-15: "sure, it says November 15. But was it ten minutes ago?"). Counts by itself: each second in the
 * first minute, then each half minute.
 */
export function When({ at }: { at: string | number | Date }) {
  const [now, setNow] = useState(() => Date.now());
  const t = new Date(at).getTime();
  const young = now - t < 60_000;
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), young ? 1000 : 30_000);
    return () => clearInterval(id);
  }, [young]);
  const a = ago(t, now);
  return (
    <span style={{ whiteSpace: "nowrap" }}>
      {new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
      {a && ` · ${a}`}
    </span>
  );
}

/**
 * A network, wherever one is named: its logo, then its name (Austin 11-12: Activity had the logo, a waiting tx
 * didn't). Sits in a sentence like a word. The one place without it: an asset row, whose token icon has the badge.
 */
export function Net({ chainId }: { chainId: number }) {
  const c = chainById(chainId);
  return (
    <span style={{ whiteSpace: "nowrap" }}>
      {c?.icon && <img src={c.icon} alt="" style={{ width: "1.05em", height: "1.05em", borderRadius: "50%", verticalAlign: "-0.17em", marginRight: "0.3em" }} />}
      {c?.name ?? `network ${chainId}`}
    </span>
  );
}

/** QR code (error correction H) with the recipient's blockie in the middle, like punk wallet; `children` sit under it, in the same card. */
export function Qr({ value, center, top, children }: { value: string; center?: string; top?: React.ReactNode; children?: React.ReactNode }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    QRCode.toDataURL(value, { errorCorrectionLevel: "H", margin: 1, width: 600, color: { dark: "#1a1b1a", light: "#ffffff" } })
      .then(setSrc)
      .catch(() => setSrc(undefined));
  }, [value]);
  return (
    <div className="qr">
      {top}
      <div style={{ position: "relative", width: "100%", maxWidth: 300 }}>
        {src && <img className="code" src={src} alt="QR code" />}
        {center && (
          <div className="mid">
            <span style={{ background: "#fff", padding: 6, borderRadius: "50%" }}>
              <Blockie address={center} size={58} />
            </span>
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

let sheetsOpen = 0;
/** A sheet is up (the iOS app's pull-down skips its reload then). */
export const sheetOpen = () => sheetsOpen > 0;

const SheetBack = createContext<React.MutableRefObject<(() => void) | null> | null>(null);

/** While `back` is set, dismissing the sheet (swipe down, Escape, tap outside) runs it instead: one step back, not all the way out. */
export function useSheetBack(back: (() => void) | null) {
  const ref = useContext(SheetBack);
  useEffect(() => {
    if (!ref) return;
    ref.current = back;
    return () => {
      if (ref.current === back) ref.current = null;
    };
  }, [ref, back]);
}

/**
 * A bottom sheet. Closes on Escape, a click outside (only if the press started outside too, so a text-select
 * drag that ends past the edge doesn't close it), or a pull down (touch: grab anywhere while it's scrolled to
 * the top, like an iOS sheet; mouse: drag the grab bar). A screen inside can make those go one step back
 * (useSheetBack).
 */
/**
 * A long list on Home (coins, positions, collectibles): about a page of it (640px, the biggest first), faded at
 * the bottom, then "Show all N". A shorter list shows whole, no button (Austin 11-12: atg.eth's hundreds of coins
 * pushed the positions a long scroll down). `rows`: the inner box lays its children out like `.assets`.
 */
export function Fold({ children, count, rows }: { children: React.ReactNode; count: number; rows?: boolean }) {
  const MAX = 640;
  const inner = useRef<HTMLDivElement>(null);
  const outer = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const el = inner.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setTall(el.scrollHeight > MAX + 60)); // a row or two over: just show them
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const folded = tall && !open;
  return (
    <>
      <div ref={outer} className={folded ? "fold folded" : "fold"} style={folded ? { maxHeight: MAX } : undefined}>
        <div ref={inner} className={rows ? "fold-rows" : undefined}>{children}</div>
      </div>
      {tall && (
        <button className="hidden-link fine" onClick={() => {
          // Close, far down a long list: back up to its top, not wherever the shorter page lands
          const top = outer.current?.getBoundingClientRect().top ?? 0;
          if (open && top < 0) window.scrollBy({ top: top - 100 });
          setOpen(!open);
        }}>
          {open ? "Close" : `Show all ${count}`}
        </button>
      )}
    </>
  );
}

export function Sheet({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y0: number; t0: number; dy: number; on: boolean } | null>(null);
  const back = useRef<(() => void) | null>(null);
  const downOnBg = useRef(false);
  const dismissRef = useRef(onClose);
  dismissRef.current = () => (back.current ? back.current() : onClose());
  const dismiss = () => dismissRef.current();
  useEffect(() => {
    // the page behind can't scroll while a sheet is up: on iOS a swipe past the sheet's end would latch onto
    // the hidden page, and the sheet stops scrolling back up
    const h = document.documentElement;
    if (sheetsOpen++ === 0) h.style.overflow = "hidden";
    return () => {
      if (--sheetsOpen === 0) h.style.overflow = "";
    };
  }, []);
  useEffect(() => {
    // only the sheet on top: Escape on Fund your relay must not close the Send sheet under it too
    const k = (e: KeyboardEvent) => {
      const all = document.querySelectorAll(".sheet-bg");
      if (e.key === "Escape" && all[all.length - 1] === bgRef.current) dismissRef.current();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  const pull = (y: number, e?: Event) => {
    const d = drag.current;
    const el = ref.current;
    if (!d || !el) return;
    const dy = y - d.y0;
    if (!d.on && dy < 6) return; // a scroll up, or a tap
    d.on = true;
    d.dy = Math.max(0, dy);
    e?.preventDefault(); // the sheet moves, not the page
    el.style.transition = "none";
    el.style.transform = `translateY(${d.dy}px)`;
  };
  const release = () => {
    const d = drag.current;
    const el = ref.current;
    drag.current = null;
    if (!d?.on || !el) return;
    const fast = d.dy / Math.max(1, Date.now() - d.t0) > 0.6; // a flick
    el.style.transition = "transform .2s ease-out";
    if (d.dy > el.offsetHeight * 0.25 || (fast && d.dy > 40)) {
      if (back.current) {
        // one step back: the sheet springs up again on the screen before
        el.style.transform = "translateY(0)";
        dismissRef.current();
      } else {
        el.style.transform = "translateY(100%)";
        setTimeout(() => {
          dismissRef.current();
          // still up (it's signing, or the next request took the sheet): back into view, not left off the screen
          setTimeout(() => ref.current && (ref.current.style.transform = "translateY(0)"), 50);
        }, 180);
      }
    } else el.style.transform = "translateY(0)";
  };
  const pullRef = useRef(pull);
  pullRef.current = pull;
  const releaseRef = useRef(release);
  releaseRef.current = release;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let inner = false; // the touch began in a list that scrolls by itself (a select's options): it's that list's swipe
    const start = (e: TouchEvent) => {
      inner = false;
      for (let n = e.target as HTMLElement | null; n && n !== el; n = n.parentElement)
        if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) inner = true;
      // only when the sheet is at its top, so scrolling its content still works
      drag.current = !inner && el.scrollTop <= 0 ? { y0: e.touches[0].clientY, t0: Date.now(), dy: 0, on: false } : null;
    };
    const move = (e: TouchEvent) => {
      if (inner) return;
      // the iOS app's page bounces (its pull-down reload): a swipe the sheet doesn't scroll itself must never
      // start that bounce, or the page and the dimmed backdrop slide down with the sheet
      const d = drag.current;
      if (e.cancelable && ((d && e.touches[0].clientY > d.y0) || el.scrollHeight <= el.clientHeight)) e.preventDefault();
      pullRef.current(e.touches[0].clientY, e);
    };
    const end = () => releaseRef.current();
    const bg = bgRef.current;
    const still = (e: TouchEvent) => e.target === bg && e.cancelable && e.preventDefault(); // the backdrop never scrolls
    bg?.addEventListener("touchmove", still, { passive: false });
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    return () => {
      bg?.removeEventListener("touchmove", still);
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
    };
  }, []);
  // mouse/pen drag on the grab bar (touch is handled above, anywhere on the sheet)
  const grabDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "touch" || e.button !== 0) return;
    e.preventDefault(); // no text selection while pulling
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y0: e.clientY, t0: Date.now(), dy: 0, on: false };
  };
  const grabMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch") pull(e.clientY);
  };
  const grabUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch") release();
  };
  return (
    <SheetBack.Provider value={back}>
      <div
        className="sheet-bg"
        ref={bgRef}
        onPointerDown={e => (downOnBg.current = e.target === e.currentTarget)}
        onClick={e => {
          if (e.target === e.currentTarget && downOnBg.current) dismiss();
          downOnBg.current = false;
        }}
      >
        <div className="sheet" ref={ref}>
          <div className="grab" onPointerDown={grabDown} onPointerMove={grabMove} onPointerUp={grabUp} onPointerCancel={grabUp} />
          {children}
        </div>
      </div>
    </SheetBack.Provider>
  );
}

/** What a tx was for, in clear signing's words ("Swap 2 USDC for … on Uniswap"): bold, dark, above its coins. Activity and
 * signing both lead with it. */
export function WhatFor({ children }: { children: React.ReactNode }) {
  return <span style={{ fontSize: 17, fontWeight: 700 }}>{children}</span>;
}

/**
 * The raw view under every signing screen (ERC-8213, lib/safe/raw.ts): a small "Details" link that opens the exact
 * bytes and hashes being signed, each copied on a tap. Closed by default: the screen itself stays plain words
 * (EXPECTATIONS #1). The one place the wallet shows hex.
 */
export function Raw({ rows }: { rows: { label: string; value: string }[] }) {
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useToast();
  if (!rows.length) return null;
  return (
    <>
      <button data-raw className="hidden-link fine" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Close details" : "Details"}
      </button>
      {open && (
        <div className="recess stack" style={{ gap: 8 }}>
          {rows.map((r, i) => (
            <button key={i} className="stack" style={{ gap: 2, textAlign: "left", border: 0, background: "none", padding: 0, font: "inherit", color: "inherit", cursor: "pointer" }} onClick={async () => setToast((await copy(r.value)) ? `${r.label} copied` : "Couldn't copy")}>
              <span className="fine">{r.label}</span>
              <span className="mono" style={{ fontSize: 12, maxHeight: 120, overflow: "auto" }}>{r.value}</span>
            </button>
          ))}
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}

/**
 * The amount box, the same everywhere a coin amount is typed (Send, Swap, Share, Request, Limits): you type dollars,
 * and the pill on its right switches to the coin and back. `value` is always the coin amount. A coin with no price
 * takes the coin only. Under it: the other unit on the left, `right` (what you have, what's left) on the right.
 * Give it a `key` per coin, so a new coin starts empty and in dollars. `startCoin`: open on the coin (a payment
 * request names a coin amount).
 */
export function AmountBox({
  value,
  onChange,
  symbol,
  decimals,
  price,
  onMax,
  maxing,
  disabled,
  right,
  startCoin,
  autoFocus,
}: {
  value: string;
  onChange: (coinAmount: string) => void;
  symbol: string;
  decimals: number;
  price?: number | null;
  onMax?: () => void;
  maxing?: boolean;
  disabled?: boolean;
  right?: React.ReactNode;
  startCoin?: boolean;
  autoFocus?: boolean;
}) {
  const [inUsd, setInUsd] = useState(!startCoin);
  const [usdIn, setUsdIn] = useState("");
  const dollars = inUsd && !!price; // no price: only the coin amount makes sense
  const toUsd = (t: string) => (t && price && isFinite(Number(t)) ? (Math.floor(Number(t) * price * 100 + 1e-6) / 100).toFixed(2) : "");
  const toCoin = (u: string) => (u && price && isFinite(Number(u)) ? (Number(u) / price).toFixed(Math.min(decimals, 8)).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : "");
  // an amount this box didn't type (Max, a filled-in request, a limit as it stands): its dollars follow it
  const own = useRef<string | null>(null);
  const priced = useRef(!!price); // and a price that arrives after the amount: the box turned to dollars and showed none
  useEffect(() => {
    if (value === own.current && priced.current === !!price) return;
    own.current = value;
    priced.current = !!price;
    setUsdIn(toUsd(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, !!price]);
  const set = (coin: string) => ((own.current = coin), onChange(coin));
  return (
    <>
      <div className="input">
        {dollars && <span className="amount-cur">$</span>}
        <input
          className="amount"
          inputMode="decimal"
          autoFocus={autoFocus}
          value={dollars ? usdIn : value}
          disabled={disabled}
          onChange={e => {
            const v = e.target.value.replace(",", ".").replace(/[^0-9.]/g, "");
            if (dollars) (setUsdIn(v), set(toCoin(v)));
            else set(v);
          }}
          placeholder="0"
        />
        {onMax && (
          <button className="pill" onClick={onMax} disabled={disabled || maxing}>
            {maxing ? "…" : "Max"}
          </button>
        )}
        {price ? (
          <button className="pill" disabled={disabled} onClick={() => (dollars || setUsdIn(toUsd(value)), setInUsd(!dollars))} aria-label={dollars ? `Type ${symbol} instead` : "Type dollars instead"}>
            {dollars ? "USD" : symbol} ⇅
          </button>
        ) : (
          <span className="unit">{symbol}</span>
        )}
      </div>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <span className="fine">{!value || !price || !(Number(value) > 0) ? "" : dollars ? `= ${fmtAmount(value)} ${symbol}` : `≈ ${fmtUsd(Number(value) * price)}`}</span>
        <span className="fine" style={{ whiteSpace: "nowrap" }}>
          {right}
        </span>
      </div>
    </>
  );
}

/**
 * A coin's balance (EXPECTATIONS #1, #2; lib/safe/proven.ts), wherever one is drawn: Home's rows, the coin pickers,
 * "You have", Send everything. Faded until this browser has proven it, full once proven, red when the chain says another number, and then `children` gets the coin
 * with the PROVEN number in it (a coin the server made up: 0). Settings → Your node off: drawn exactly as before.
 * Only the numbers: `children` draws them from the coin it's handed. `as`: its element (a div in a row of divs).
 * `keep`: the number is what a transaction moves (Send everything), so it's never swapped, only faded or red.
 */
export function Proven({ a, as: Tag = "span", className, keep, children }: { a: Asset; as?: "span" | "div"; className?: string; keep?: boolean; children: (a: Asset) => React.ReactNode }) {
  const p = useProven(null, undefined);
  const s = p.state(a);
  const shown = s === "wrong" && !keep ? provenCoin(a, p.proven(a)) : a;
  const cls = s === null ? className : `${className ? `${className} ` : ""}proven ${s === "checked" ? "" : s === "wrong" ? "wrong" : "faded"}`.trim();
  return <Tag className={cls}>{children(shown)}</Tag>;
}
/** A wrong coin's mark: a small red ! by its numbers, nothing when the coin isn't wrong. No words in the row (Austin
 * 11-13: color and an icon, never text next to the thing). A tap opens what we know: our server's number, the network's. */
export function ProvenMark({ a }: { a: Asset }) {
  const p = useProven(null, undefined);
  const [open, setOpen] = useState(false);
  if (p.state(a) !== "wrong") return null;
  const b = provenCoin(a, p.proven(a));
  const tap = (e: React.SyntheticEvent) => (e.stopPropagation(), e.preventDefault(), setOpen(true));
  return (
    // the row it sits in is often a button (Home: tap to send): a tap on the mark or in its sheet is not a tap on the row
    <span className="proven-mark" onClick={e => e.stopPropagation()}>
      <span role="button" tabIndex={0} aria-label={`${a.symbol}: why it's red`} onClick={tap} onKeyDown={e => (e.key === "Enter" || e.key === " ") && tap(e)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 7v6M12 16.6v.4" />
        </svg>
      </span>
      {open && <ProvenSheet a={a} b={b} onClose={() => setOpen(false)} />}
    </span>
  );
}
/** What a wrong coin's mark opens: our server's number struck out, the network's under it. Its own sheet over the
 * page (the row is inside a folded list, and may be inside another sheet: a swipe down closes only this one). */
function ProvenSheet({ a, b, onClose }: { a: Asset; b: Asset; onClose: () => void }) {
  useSheetBack(onClose);
  return createPortal(
    <Sheet onClose={onClose}>
          <div className="stack" style={{ gap: 14 }}>
            <div className="row" style={{ gap: 10 }}>
              <TokenIcon symbol={a.symbol} asset={a.asset} chainId={a.chainId} logo={a.logo} />
              <b>{a.symbol}</b>
            </div>
            <div className="row" style={{ justifyContent: "space-between", gap: 12 }}>
              <span className="fine">Our server</span>
              <s className="fine">{fmtAmount(a.formatted)} {a.symbol}</s>
            </div>
            <div className="row" style={{ justifyContent: "space-between", gap: 12 }}>
              <Net chainId={a.chainId} />
              <b>{fmtAmount(b.formatted)} {a.symbol}</b>
            </div>
            <button className="btn" onClick={onClose}>Done</button>
          </div>
    </Sheet>,
    document.body,
  );
}
/** The coin with the proven number in place of the server's: dollars at the server's price. */
export function provenCoin(a: Asset, n: bigint | null | undefined): Asset {
  const b = n ?? 0n; // null: no balanceOf at all (a coin the server made up)
  const formatted = formatUnits(b, a.decimals);
  return { ...a, balance: String(b), formatted, usd: a.price === null ? null : Number(formatted) * a.price };
}

/**
 * Money moving, the same everywhere: out is red with −, in is green with +, dollars after it in grey. `least`: a
 * minimum (a swap's "at least"), shown as "or more". Every screen that shows what a transaction pays or gets uses this.
 * `dollars`: the amount in dollars alone (a claim's big number): the same sign and color, no coin.
 */
export function Money({ amount: a = "", symbol = "", usd: u, get, least, unknown, dollars, size = 20 }: { amount?: string; symbol?: string; usd?: number | null; get?: boolean; least?: boolean; unknown?: boolean; dollars?: number; size?: number }) {
  if (dollars !== undefined)
    return (
      <span style={{ fontSize: size, fontWeight: 700, color: get ? "var(--mint-d)" : "var(--coral)" }}>
        {get ? "+" : "−"}
        {fmtUsd(dollars)}
      </span>
    );
  // unknown: no number we can read (a router's "all of it" flag): the coin, and that we don't know how much
  if (unknown)
    return (
      <span style={{ fontSize: size, fontWeight: 700, color: get ? "var(--mint-d)" : "var(--coral)" }}>
        {get ? "+" : "−"} {symbol} <span className="fine" style={{ fontWeight: 400 }}>(amount not known)</span>
      </span>
    );
  return (
    <span style={{ fontSize: size, fontWeight: 700, color: get ? "var(--mint-d)" : "var(--coral)" }}>
      {get ? "+" : "−"}
      {fmtAmount(a)} {symbol}
      {least ? " or more" : ""}
      {u !== undefined && u !== null && <span className="fine" style={{ fontWeight: 400 }}> ({fmtUsd(u)})</span>}
    </span>
  );
}

/**
 * The one way out to another page: a small pill that always opens a NEW window (the wallet stays where it was).
 * Use it everywhere something "ejects" — a tx's own page, Safe{Wallet}, an explorer — so it looks and acts the same.
 * No children: the eject icon. With children: that text and ↗.
 */
export function Eject({ href, title = "See it on the explorer", children }: { href: string; title?: string; children?: React.ReactNode }) {
  // never stretched: as wide as its words, on the right. A block explorer is the bare icon, never the word (11-12)
  return (
    <a className="pill" href={href} target="_blank" rel="noopener noreferrer" title={title} aria-label={title} style={{ flex: "none", justifySelf: "end", ...(children ? {} : { width: 38, padding: 0, justifyContent: "center" }) }}>
      {children ? (
        <>{children} ↗</>
      ) : (
        <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
        </svg>
      )}
    </a>
  );
}

/** The end of a finished screen: Done (white, the only button) and, when there's a tx to see, the small ⏏ in the sheet's top right. */
export function DoneBar({ onDone, href }: { onDone: () => void; href?: string | false | null }) {
  return (
    <>
      {href && (
        <div style={{ position: "absolute", top: 20, right: 20 }}>
          <Eject href={href} />
        </div>
      )}
      <button className="btn wide" onClick={onDone}>
        Done
      </button>
    </>
  );
}

/** A connected site, the same row on Home and in the Connect sheet: its logo, its name (a link out, ↗), the red ✕. */
export function SiteRow({ name, url, icon, onDrop }: { name: string; url: string; icon?: string; onDrop: () => void }) {
  return (
    <div className="asset">
      <div className="logo">{icon ? <img src={icon} alt="" /> : (name || "?").slice(0, 1)}</div>
      <a className="grow" href={url} target="_blank" rel="noopener noreferrer">
        <div className="sym">{name || "A site"} ↗</div>
        <div className="fine">{url.replace(/^https?:\/\//, "")}</div>
      </a>
      <RemoveX label="Disconnect" onClick={onDrop} />
    </div>
  );
}

/** A tx that ran, said in a card or a row: ✓ Executed, and the explorer icon on the right. The same line everywhere. */
export function ExecutedLine({ href }: { href?: string | false | null }) {
  return (
    <p className="row" style={{ gap: 8, justifyContent: "space-between" }}>
      <b>✓ Executed</b> {href && <Eject href={href} />}
    </p>
  );
}

/**
 * Copy a link: dark gray (the other likely thing to do), never a pop-out. Alone it's a small icon button (a tx's link
 * for the other signers); with `label` a pill with the words. `message`: what the toast says once copied.
 * `green`: copying is the one thing left to do (the first page inside a wallet app's browser, where passkeys can't work).
 */
/**
 * Send or Swap, at the top of both forms (Austin 11-15): a tap on a coin opens Send with it, and one tap here swaps
 * that same coin (the amount comes along). The one you're on is pressed in, like every picked pill.
 */
/** How much a price moved: "+1.2%" green, "−1.2%" red, gray when it didn't. The one way a move is drawn (a coin's row, its chart). */
export function Change({ v }: { v: number | null | undefined }) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const pct = Math.abs(v * 100);
  const flat = pct < 0.005;
  return (
    <span className="change" style={flat ? undefined : { color: v > 0 ? "var(--mint-d)" : "var(--coral)" }}>
      {flat ? "" : v > 0 ? "+" : "−"}
      {pct.toLocaleString("en-US", { minimumFractionDigits: pct < 100 ? 2 : 0, maximumFractionDigits: pct < 100 ? 2 : 0 })}%
    </span>
  );
}

export function SendOrSwap({ on, onOther, disabled }: { on: "send" | "swap"; onOther: () => void; disabled?: boolean }) {
  return (
    <div className="pair send-or-swap">
      {(["send", "swap"] as const).map(k => (
        <button key={k} className={`pill ${k === on ? "on" : ""}`} aria-pressed={k === on} disabled={disabled} onClick={k === on ? undefined : onOther}>
          {k === "send" ? "Send" : "Swap"}
        </button>
      ))}
    </div>
  );
}

export function CopyLink({ link, message = "Link copied. Send it to the other signers.", label, green }: { link: string; message?: string; label?: React.ReactNode; green?: boolean }) {
  const [toast, setToast] = useToast();
  const go = async () => setToast((await copy(link)) ? message : "Couldn't copy");
  return (
    <>
      {label ? (
        <button className={green ? "pill go" : "pill dark"} onClick={go}>
          <CopyIcon size={16} /> {label}
        </button>
      ) : (
        <button className="pill dark" title="Copy a link to it" aria-label="Copy a link to it" style={{ width: 38, padding: 0, justifyContent: "center", flex: "none" }} onClick={go}>
          <CopyIcon size={16} />
        </button>
      )}
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}

/** Copy an address: one pill, one message ("Address copied"). `label`: what the pill says after the icon (none = icon only). */
export function CopyAddress({ address, label = "Copy address", style }: { address: string; label?: React.ReactNode; style?: React.CSSProperties }) {
  const [toast, setToast] = useToast();
  return (
    <>
      <button className="pill" style={style} aria-label="Copy the address" onClick={async () => setToast((await copy(address)) ? "Address copied" : "Couldn't copy")}>
        <CopyIcon size={16} />
        {label}
      </button>
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}

/** Remove / delete / end: the small red ✕ (EXPECTATIONS #2): far left when a green button follows it, else on the right. */
export function RemoveX({ onClick, disabled, label = "Remove", busy }: { onClick: () => void; disabled?: boolean; label?: string; busy?: boolean }) {
  return (
    <button className="pill stop" style={{ width: 38, padding: 0, justifyContent: "center", flex: "none" }} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      {busy ? "…" : "✕"}
    </button>
  );
}

export function ScanIcon({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
      <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" />
      <path d="M7 12h10" />
    </svg>
  );
}

/** The home screen's green button: send, and it opens on the scanner. A filled paper plane with the scan mark inside, dead center of the button. */
export function SendScanIcon({ size = 48 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" strokeLinecap="round" strokeLinejoin="round" style={{ overflow: "visible" }}>
      <path d="M44 6.5 3 21.5l13 8 6 17z" fill="currentColor" stroke="currentColor" strokeWidth="4" />
      <g fill="none" stroke="var(--mint-d)" strokeWidth="2.7" transform="translate(18.75 18.75) scale(.75)">
        <path d="M0 4V1.5A1.5 1.5 0 0 1 1.5 0H4M10 0h2.5A1.5 1.5 0 0 1 14 1.5V4M14 10v2.5a1.5 1.5 0 0 1-1.5 1.5H10M4 14H1.5A1.5 1.5 0 0 1 0 12.5V10" />
        <path d="M3.5 7h7" />
      </g>
    </svg>
  );
}

export function SendIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 3 10 14M21 3l-7 18-4-7-7-4 18-7z" />
    </svg>
  );
}

export function TrashIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3" />
    </svg>
  );
}

export function ReceiveIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3v12M7 10l5 5 5-5M4 20h16" />
    </svg>
  );
}

export function SwitchIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4" />
    </svg>
  );
}

export function SwapIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7 4v14M3 14l4 4 4-4M17 20V6M13 10l4-4 4 4" />
    </svg>
  );
}

export function AppsIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round">
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" />
    </svg>
  );
}

export function CopyIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="12" height="12" rx="2.5" />
      <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5" />
    </svg>
  );
}

/** This device's passkey check, drawn: a face scan for Face ID, else a fingerprint (Touch ID, Windows Hello, …). */
export function BioIcon({ size = 22 }: { size?: number }) {
  if (bio() === "Face ID")
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 8V5.5A2.5 2.5 0 0 1 5.5 3H8M16 3h2.5A2.5 2.5 0 0 1 21 5.5V8M21 16v2.5a2.5 2.5 0 0 1-2.5 2.5H16M8 21H5.5A2.5 2.5 0 0 1 3 18.5V16" />
        <path d="M8.5 9v1.5M15.5 9v1.5M12 9v4h-1M9 16c1.8 1.4 4.2 1.4 6 0" />
      </svg>
    );
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4M14 13.12c0 2.38 0 6.38-1 8.88M17.29 21.02c.12-.6.43-2.3.5-3.02" />
      <path d="M2 12a10 10 0 0 1 18-6M2 16h.01M21.8 16c.2-2 .131-5.354 0-6M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2" />
      <path d="M8.65 22c.21-.66.45-1.32.57-2M9 6.8a6 6 0 0 1 9 5.2v2" />
    </svg>
  );
}

/** This device's passkey as a signer: its icon and name (Touch ID on a Mac), never the address (that's at the
 * bottom of Settings). */
export function BioSigner() {
  return (
    <span className="row" style={{ gap: 8, minWidth: 0 }}>
      <BioIcon />
      <span style={{ fontSize: 15, fontWeight: 600 }}>{bio()}</span>
    </span>
  );
}

export function PencilIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 20h4L19 9l-4-4L4 16v4z" />
      <path d="M13.5 6.5l4 4" />
    </svg>
  );
}

export function useToast(): [string | null, (m: string) => void] {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 1800);
    return () => clearTimeout(t);
  }, [msg]);
  return [msg, setMsg];
}

export async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** A network's logo, round. */
export function ChainIcon({ chainId, size = 20 }: { chainId: number; size?: number }) {
  const src = chainById(chainId)?.icon;
  return src ? <img src={src} alt="" width={size} height={size} style={{ borderRadius: "50%", display: "block", flexShrink: 0 }} /> : null;
}
const TW_CHAIN: Record<number, string> = { 8453: "base", 1: "ethereum", 42161: "arbitrum", 10: "optimism", 137: "polygon", 43114: "avalanchec", 56: "smartchain", 100: "xdai", 42220: "celo", 146: "sonic" };
const LOCAL_TOKEN: Record<string, string> = { ETH: "/tokens/eth.png", WETH: "/tokens/eth.png", USDC: "/tokens/usdc.png" };

/**
 * A token's logo with its network as a small badge in the corner (talk-to-your-wallet's look). Sources, in
 * order: our own copy (ETH, USDC), the logo Alchemy returned, Trust Wallet's assets repo by chain + address,
 * then the first letter.
 */
export function TokenIcon({
  symbol,
  asset,
  chainId,
  logo,
  size = 40,
}: {
  symbol: string;
  asset: string;
  chainId: number;
  logo?: string;
  size?: number;
}) {
  const sources = [
    LOCAL_TOKEN[symbol.toUpperCase()],
    logo,
    TW_CHAIN[chainId] && !/^0x0+$/.test(asset)
      ? `https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/${TW_CHAIN[chainId]}/assets/${getAddress(asset)}/logo.png`
      : undefined,
  ]
    .filter((s): s is string => !!s)
    .map(s => viaHome(s)!); // No external traffic: through this copy, over Tor
  const [i, setI] = useState(0);
  useEffect(() => setI(0), [sources.join()]); // another coin in the same place: its own logo
  const badge = Math.round(size * 0.42);
  return (
    <span className="token" style={{ width: size, height: size }}>
      {i < sources.length ? (
        <img src={sources[i]} alt="" width={size} height={size} loading="lazy" decoding="async" onError={() => setI(i + 1)} />
      ) : (
        <span className="letter" style={{ fontSize: size * 0.42 }}>
          {symbol.slice(0, 1)}
        </span>
      )}
      {chainById(chainId)?.icon && <img className="badge" src={chainById(chainId)!.icon} alt={chainById(chainId)?.name} width={badge} height={badge} />}
    </span>
  );
}

/**
 * The scanner for an address box: its own sheet over the page, the same look as Send's scan screen (title, the short
 * camera, Paste address), with no WalletConnect. It closes itself on a scan or a paste. Inside another sheet, a
 * swipe down or Escape closes only the scanner.
 */
function ScanSheet({ onText, onClose }: { onText: (text: string) => void; onClose: () => void }) {
  useSheetBack(onClose);
  return createPortal(
    <Sheet onClose={onClose}>
      <div className="stack">
        <h2>Scan</h2>
        <Scanner short onResult={onText} />
        <button className="btn wide" onClick={async () => onText(((await navigator.clipboard?.readText().catch(() => "")) ?? "").trim())}>
          Paste address
        </button>
      </div>
    </Sheet>,
    document.body,
  );
}

/**
 * The scan button for an address field: `pill` goes inside the `.input`, `camera` right under it (the scanner's sheet,
 * and what went wrong). A read QR (0x…, name.eth, a payment link) hands its recipient to `onAddress`.
 */
export function useAddressScan(onAddress: (to: string) => void) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = useCallback(() => setOpen(false), []);
  const pill = (
    <button type="button" className="pill" onClick={() => (setError(null), setOpen(true))} aria-label="Scan">
      <ScanIcon size={20} />
    </button>
  );
  const camera = (
    <>
      {open && (
        <ScanSheet
          onClose={close}
          onText={text => {
            setOpen(false);
            if (!text) return;
            const r = parse(text);
            if (r.kind !== "pay") return setError("That isn't an address.");
            onAddress(r.to);
          }}
        />
      )}
      {error && <span className="err">{error}</span>}
    </>
  );
  return { pill, camera };
}

/** The address cut in the middle (0x1234…cdef) to fit its input's width, or null when it fits whole or isn't an address. */
function useMiddleCut(field: React.RefObject<HTMLInputElement | null>, full: string | null) {
  const [cut, setCut] = useState<string | null>(null);
  useEffect(() => {
    const el = field.current;
    if (!el || !full) return setCut(null);
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return setCut(null);
    const fit = () => {
      const cs = getComputedStyle(el);
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
      if (room <= 0 || ctx.measureText(full).width <= room) return setCut(null);
      const hex = full.slice(2);
      let k = 1; // hex characters kept on each side
      while (k < 19 && ctx.measureText(`0x${hex.slice(0, k + 1)}…${hex.slice(-(k + 1))}`).width <= room) k++;
      setCut(`0x${hex.slice(0, k)}…${hex.slice(-k)}`);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    document.fonts?.ready.then(fit);
    return () => ro.disconnect();
  }, [field, full]);
  return cut;
}

/**
 * THE address box. Every place an address is typed uses this one, so they all work the same (Austin 11-12).
 * Takes 0x…, a name (nick.eth), or a word alone (lil → lil.inst.eth). The box always shows what was typed: the text
 * and the cursor are never touched, so `nick` goes on to `nick.eth`. A match shows under the box.
 * `onChange` gets the address (and the name that was looked up), or null.
 * `value` + `onText`: the text is held outside (Send fills it from a scan). `onScan`: the scan pill opens the
 * caller's own scanner. `scan={false}`: no pill (the screen is already a scanner). `after`: a button beside the box
 * (Add): it stays level with the box when a match shows under it.
 */
const lookedUp = new Map<string, Address>(); // names already answered: a box that comes back (Back from the review) has its match at once
export function AddressInput({
  initial,
  value,
  onText,
  onChange,
  placeholder = "0x… or name.eth",
  chain,
  scan = true,
  onScan,
  onEnter,
  after,
  inside,
  autoFocus,
}: {
  autoFocus?: boolean;
  initial?: string;
  value?: string;
  onText?: (t: string) => void;
  onChange: (a: Address | null, name?: string) => void;
  placeholder?: string;
  chain?: number;
  scan?: boolean;
  onScan?: () => void;
  onEnter?: () => void;
  after?: React.ReactNode;
  inside?: React.ReactNode; // another button in the box, before the scan button
}) {
  const [own, setOwn] = useState(initial ?? "");
  const text = value ?? own;
  const setText = (t: string) => (onText ? onText(t) : setOwn(t));
  const [addr, setAddr] = useState<Address | null>(null);
  const [name, setName] = useState<string | null>(null); // the name that was looked up: as typed, or lil.inst.eth for a bare "lil"
  const [looking, setLooking] = useState(false);
  const [missed, setMissed] = useState(false); // the lookup answered: no such name
  const tell = useRef(onChange);
  tell.current = onChange;
  useEffect(() => {
    const v = nameIn(text);
    const set = (a: Address | null, n: string | null) => {
      setAddr(a);
      setName(n);
      setMissed(false);
      tell.current(a, n ?? undefined);
    };
    // capitals that fail the checksum are taken anyway, set right; the red line under the box says so (Austin 11-20)
    if (isAddress(v, { strict: false })) return set(getAddress(v.toLowerCase()), null);
    const lookup = nameTyped(v, true);
    const before = lookup ? lookedUp.get(lookup) : undefined;
    set(before ?? null, before && lookup ? lookup : null);
    if (!lookup) return;
    if (v.includes(".") && !before) setLooking(true); // a word alone is tried quietly: no "Looking up…" on the way to nick.eth
    let live = true; // a late answer for older text must never land on newer text
    let t: ReturnType<typeof setTimeout>;
    const look = async () => {
      const j = await fetch(`/api/ens?name=${encodeURIComponent(lookup)}`).then(r => r.json()).catch(() => null);
      if (!live) return;
      if (!j) return void (t = setTimeout(look, 3_000)); // no answer: ask again, it isn't "no such name"
      setLooking(false);
      if (j?.address) (lookedUp.set(lookup, getAddress(j.address)), set(getAddress(j.address), lookup));
      else if (j) (lookedUp.delete(lookup), set(null, null), setMissed(v.includes(".") && (!j.error || j.error === "not an ENS name"))); // not on "Too many"; a word alone stays quiet, like "Looking up…"
    };
    t = setTimeout(look, 350);
    return () => {
      live = false;
      clearTimeout(t);
      setLooking(false); // else "Looking up…" sticks when the next text isn't a name
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  const cam = useAddressScan(setText);
  // A full 0x address too long for the box shows its start and end with … between (Austin 11-16: a paste showed only
  // the end). Only the view is short: the input still holds the whole address, so a copy copies all of it. Shown while
  // the box isn't being edited: a tap, a key or a selection shows the whole text again; a paste or a scan shortens it.
  const [focused, setFocused] = useState(false);
  const [tidy, setTidy] = useState(true);
  const full = isAddress(text.trim(), { strict: false }) ? text.trim() : null;
  const field = useRef<HTMLInputElement>(null);
  const shortView = useMiddleCut(field, full);
  const showShort = !!shortView && (!focused || tidy);
  const untidy = () => setTidy(false);
  return (
    // minWidth 0: in a grid (.stack) the box must shrink to the card, or the Add button after it runs off the edge
    <div style={{ display: "grid", gap: 6, minWidth: 0, gridTemplateColumns: "minmax(0, 1fr)" }}>
      <div className="row" style={{ gap: 6 }}>
        <div className="input grow">
          {addr && !name && <Blockie address={addr} size={30} />}
          <span style={{ position: "relative", flex: 1, minWidth: 0, display: "flex" }}>
            <input
              ref={field}
              autoFocus={autoFocus}
              value={text}
              onChange={e => {
                const v = addressIn(e.target.value);
                setTidy(isAddress(v.trim()) && v.length - text.length > 20); // pasted (or filled) whole: show it short
                setText(v);
              }}
              onKeyDown={e => (e.key === "Enter" ? addr && onEnter?.() : e.key !== "Tab" && e.key !== "Shift" && untidy())}
              onPointerDown={untidy}
              onSelect={e => {
                const t = e.currentTarget;
                if (t.selectionStart !== t.selectionEnd) untidy();
              }}
              onFocus={() => setFocused(true)}
              onBlur={() => (setFocused(false), setTidy(true))}
              placeholder={placeholder}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              style={showShort ? { color: "transparent", caretColor: "transparent" } : undefined}
            />
            {showShort && (
              <span aria-hidden style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", pointerEvents: "none", whiteSpace: "nowrap", overflow: "hidden", fontSize: 18, fontWeight: 600 }}>
                {shortView}
              </span>
            )}
          </span>
          {inside}
          {scan &&
            (onScan ? (
              <button type="button" className="pill" onClick={onScan} aria-label="Scan">
                <ScanIcon size={20} />
              </button>
            ) : (
              cam.pill
            ))}
        </div>
        {after}
      </div>
      {looking && <span className="fine">Looking up {text}…</span>}
      {/* a name that was looked up and isn't there (atg..eth): say so, or Review is grey with no reason (Austin 12-01) */}
      {missed && !looking && <span className="err">No address for {nameIn(text)}. Check the spelling.</span>}
      {/* 40 hex characters that fail the checksum: a wrong capital, or a wrong character (the two look the same). It is
          used anyway; one red line says so, and its link shows where the address leads. No buttons (Austin 11-20) */}
      {addr && !name && !isAddress(nameIn(text)) && (
        <span className="err">
          Checksum failed.{" "}
          <a href={`https://address.vision/${addr}`} target="_blank" rel="noopener noreferrer" style={{ color: "inherit", textDecoration: "underline" }}>
            Double-check this address
          </a>
          .
        </span>
      )}
      {addr && name && <Who address={addr} chain={chain} label={text.includes(".") ? undefined : name} />}
      {addr && name && <NameMoved name={name} address={addr} />}
      {cam.camera}
    </div>
  );
}

/** The wedgie's green button, drawn inline in text. Never name the buttons A/B/X/Y: people see green and red. */
/** What a tx is doing right now, on its button: the same words everywhere (Send, Swap, a site's request, Share, Send everything). */
export function stageLabel(stage?: string | null): React.ReactNode {
  switch (stage) {
    case "quote":
      return "Getting the fee…";
    case "signing":
      return "Signing…";
    case "signing-hot":
      return "Sign in your browser wallet…";
    case "signing-wedgie":
      return <>Press <GreenButton /> on the wedgie…</>;
    case "sending":
    case "confirming": // still executing until it's in a block: one word for both (EXPECTATIONS: Executing…, ✓ Executed)
      return "Executing…";
  }
  return "…";
}

// Your own browser wallet executes it and pays the gas: no relay, no fee. One part, so it says the same on every
// screen and stays on one line (Austin 11-15: "(no fee, I pay gas)" wrapped the button to two lines). The words say
// who pays (Austin 12-06: "Execute from my wallet" didn't).
export const FROM_MINE = "I'll pay the gas and execute";
// a watched plain address: the wallet is the browser wallet, so there is no other way to pay and nothing to say about gas
const MINE_GO = "Execute from my wallet";
export function FromMine({ onClick }: { onClick: () => void }) {
  return (
    <button className="btn btn-dark wide" title="No fee. Your browser wallet pays the gas." onClick={onClick}>
      {FROM_MINE}
    </button>
  );
}

/** While `fn` is set, the Fund your relay sheet (a copy on your own computer, its relay empty) has this screen's
 * "I'll pay the gas and execute" as its dark button. */
export function useOfferMine(fn: (() => void) | null | false | undefined) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => offerMine(() => ref.current || null), []);
}
/** Counts up each time the relay of a copy on your own computer gets funded: a screen asks for its fee again. */
export function useRelayFunded() {
  const [n, setN] = useState(0);
  useEffect(() => {
    const f = () => setN(x => x + 1);
    window.addEventListener(RELAY_FUNDED, f);
    return () => window.removeEventListener(RELAY_FUNDED, f);
  }, []);
  return n;
}

// A wallet opened to watch that is a plain address (send.ts asItself): the green button at the bottom. "Connect my
// wallet" until a browser wallet here holds that address, then it executes from it (Austin 11-15). One part: Send,
// Swap and a site's request.
export function MineGo({ address, chainId, busy, disabled, label = MINE_GO, onGo, onError }: { address: Address; chainId: number; label?: string; busy?: React.ReactNode; disabled?: boolean; onGo: () => void; onError: (e: string | null) => void }) {
  // which wallet holds it (MetaMask, Rainbow), read again when the window comes back: the account may have changed there
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => {
      hotName(address).then(n => live && setName(n));
      hotChain(address).then(c => live && setOn(c));
    };
    read();
    window.addEventListener("focus", read);
    // the wallet's own network, as it is now: a local call to the extension, no network read (so 3 s is free)
    const t = setInterval(() => !document.hidden && read(), 3000);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
      clearInterval(t);
    };
  }, [address]);
  const [on, setOn] = useState<number | null>(null); // the network the wallet is on
  const [switching, setSwitching] = useState(false);
  async function toNet() {
    onError(null);
    setSwitching(true);
    try {
      await hotSwitch(address, chainId, true);
      setOn(await hotChain(address));
    } catch (e) {
      onError(friendly(e));
    }
    setSwitching(false);
  }
  async function tap() {
    if (name && wrong) return toNet();
    if (name) return onGo();
    onError(null);
    try {
      await connectHot([address]);
      setName((await hotName(address)) ?? "Browser wallet");
      setOn(await hotChain(address)); // on another network: the button says Switch network next
    } catch (e) {
      onError(friendly(e));
    }
  }
  // one green button, three steps (Austin 11-15): Connect my wallet, Switch network to X while the wallet is on
  // another one, then Execute from my wallet
  const wrong = on !== null && on !== chainId;
  // connected: said under the button, and the red ✕ left of it disconnects (Austin 11-15: "hard to tell that I
  // have my wallet connected")
  return (
    <>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        {name && <RemoveX label="Disconnect" disabled={!!busy} onClick={() => hotDrop(address).then(() => setName(null))} />}
        <button className="btn btn-green wide" style={{ flex: 1 }} disabled={name && wrong ? switching || !!busy : disabled || !!busy} onClick={tap}>
          {busy ?? (!name ? "Connect my wallet" : wrong ? <>Switch network to <Net chainId={chainId} /></> : label)}
        </button>
      </div>
      {name && (
        <p className="fine center">
          {name} connected: <Who flat address={address} size={16} />
          {on !== null && <> on {chainById(on) ? <Net chainId={on} /> : "another network"}</>}
        </p>
      )}
    </>
  );
}

export function GreenButton() {
  return <span className="green-key" role="img" aria-label="the green button" />;
}

export function GearIcon({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

/** A bank card: buying crypto with dollars (Austin 12-22). */
export function BuyIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <path d="M2.5 10h19M6.5 15h4" />
    </svg>
  );
}

/** Fills toward the end over about `ms`, then creeps; the step replaces it when the change shows up. */
export function TimedBar({ ms }: { ms: number }) {
  const [go, setGo] = useState(false);
  useEffect(() => {
    const t = requestAnimationFrame(() => setGo(true));
    return () => cancelAnimationFrame(t);
  }, []);
  return (
    <div className="progress">
      <div style={{ width: go ? "95%" : "2%", transitionDuration: `${ms}ms` }} />
    </div>
  );
}

/** A fee of this many dollars or more is drawn big and yellow (Austin 12-12: "make it clear that you're spending a
 * lot of money on gas. But don't ever stop them"). It is only said: no send is refused for its fee. */
export const BIG_FEE_USD = 5;
/** A fee, the one way to draw one: the coin, then dollars; big and yellow from BIG_FEE_USD up. */
export function FeeOf({ n, symbol, dollars }: { n: number; symbol: string; dollars?: number | null }) {
  const text = feeWords(n, symbol, dollars);
  return dollars !== null && dollars !== undefined && dollars >= BIG_FEE_USD ? <b className="big-fee">⚠ {text} · big fee</b> : <>{text}</>;
}
/** The relay's fee from its quote. "None" when your browser wallet executes it and pays the gas. */
export function Fee({ fee, token, coin }: { fee: { feeUsdc: string | bigint; feeEth: string | bigint; self?: boolean }; token: "usdc" | "eth"; coin: string }) {
  if (fee.self) return <>None</>;
  const dollars = Number(BigInt(fee.feeUsdc)) / 1e6;
  return <FeeOf n={token === "usdc" ? dollars : Number(BigInt(fee.feeEth)) / 1e18} symbol={token === "usdc" ? "USDC" : coin} dollars={dollars} />;
}
