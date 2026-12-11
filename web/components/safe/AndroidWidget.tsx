"use client";

import { useEffect, useState } from "react";
import { Sheet, Who } from "../bits";

// The Android app's home screen widgets (github.com/clawdbotatg/instant-wallet-android) need to know which
// wallet is this phone's. On Android the wallet runs in the phone's browser, where the app can't look (the
// iPhone app asks the page directly, SafeApp.tsx). So the app opens this page with
//   ?widget=<a number it made>&has=<the wallet its widget shows, or none>
// and when this wallet is another one, a sheet offers it. The green button is a link back to the app:
//   instantwallet://wallet?ask=<that number>&address=0x…&name=…
// A phone won't follow that link without a tap, so it is always a button. Only the address and the name go.
// In a browser, and in the iPhone app, none of this shows: nothing else opens the page with ?widget=.
type Ask = { ask: string; has: string | null; tap: boolean };
const KEY = "iw:widget-ask";
const NO = "iw:widget-no"; // "Not now" for this wallet: asked again only by a tap on the widget itself

// read as the page loads: the address bar turns into the wallet's own link soon after
if (typeof window !== "undefined") {
  try {
    const q = new URLSearchParams(location.search);
    const ask = q.get("widget");
    if (ask && /^[0-9a-f]{32}$/.test(ask)) sessionStorage.setItem(KEY, JSON.stringify({ ask, has: q.get("has"), tap: q.get("tap") === "1" } satisfies Ask));
  } catch {}
}

export function AndroidWidget({ address, name }: { address: string; name: string | null }) {
  const [ask, setAsk] = useState<Ask | null>(null);
  useEffect(() => {
    try {
      const a: Ask | null = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
      if (!a) return;
      const same = a.has?.toLowerCase() === address.toLowerCase();
      const no = !a.tap && localStorage.getItem(NO) === address.toLowerCase();
      if (same || no) sessionStorage.removeItem(KEY);
      else setAsk(a);
    } catch {}
  }, [address]);
  if (!ask) return null;

  const close = (no: boolean) => {
    try {
      sessionStorage.removeItem(KEY);
      if (no) localStorage.setItem(NO, address.toLowerCase());
      else localStorage.removeItem(NO);
    } catch {}
    setAsk(null);
  };
  const href = `instantwallet://wallet?ask=${ask.ask}&address=${address}${name ? `&name=${encodeURIComponent(name)}` : ""}`;
  return (
    <Sheet onClose={() => close(true)}>
      <div className="stack">
        <h2>Home screen widget</h2>
        <div className="row" style={{ justifyContent: "center" }}>
          <Who address={address} />
        </div>
        <p className="fine">Show this wallet&apos;s balance on your home screen. The widget can&apos;t sign or move money.</p>
        <a className="btn btn-green wide" href={href} onClick={() => setTimeout(() => close(false), 400)}>
          Show it on my widget
        </a>
        <button className="btn wide" onClick={() => close(true)}>
          Not now
        </button>
      </div>
    </Sheet>
  );
}
