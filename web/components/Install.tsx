"use client";
import { useEffect, useState } from "react";
import { APP_STORE, CHROME_STORE, RUN_LOCAL, installFor } from "@/lib/install";

/** /install: every way to get Instant Wallet. Green is the one for this device; with none, opening the wallet is. */
export function Install() {
  const [fits, setFits] = useState<ReturnType<typeof installFor>>(null);
  const [known, setKnown] = useState(false);
  useEffect(() => (setFits(installFor()), setKnown(true)), []);
  const out = { target: "_blank", rel: "noopener noreferrer" };
  const rows = [
    { id: "iphone", href: APP_STORE, label: "iPhone app" },
    { id: "extension", href: CHROME_STORE, label: "Chrome extension" },
  ].sort((a, b) => Number(b.id === fits) - Number(a.id === fits));
  return (
    <div className="app">
      <div className="welcome">
        <img className="mark" src="/mark.png" alt="" />
        <div className="stack">
          <h1>Install</h1>
        </div>
        <div className="stack">
          {rows.map((r) => (
            <a key={r.id} className={`btn wide ${r.id === fits ? "btn-green" : ""}`} href={r.href} {...out}>
              {r.label} ↗
            </a>
          ))}
          <a className="btn wide" href={RUN_LOCAL} {...out}>
            Run it on your own computer ↗
          </a>
          <a className={`btn wide ${known && !fits ? "btn-green" : ""}`} href="/">
            Open in this browser
          </a>
        </div>
        <p className="fine">The extension connects sites on your computer to your wallet. It holds no keys.</p>
      </div>
    </div>
  );
}
