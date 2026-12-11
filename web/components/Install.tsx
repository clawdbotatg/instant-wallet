/* eslint-disable @next/next/no-img-element */
import { APP_STORE, CHROME_STORE, RUN_LOCAL } from "@/lib/install";

/** /install: every way to get Instant Wallet, in the welcome page's colors (Austin 11-30): the iPhone app green, the
 * extension dark gray, this browser white, Run it locally red. The same on every device. */
export function Install() {
  const out = { target: "_blank", rel: "noopener noreferrer" };
  return (
    <div className="app">
      <div className="welcome">
        <img className="mark" src="/mark.png" alt="" />
        <div className="stack">
          <h1>Install</h1>
        </div>
        <div className="stack">
          <a className="btn btn-green wide" href={APP_STORE} {...out}>
            iPhone app ↗
          </a>
          <a className="btn btn-dark wide" href={CHROME_STORE} {...out}>
            Chrome extension ↗
          </a>
          <a className="btn wide" href="/">
            Open in this browser
          </a>
          <a className="btn btn-red wide" href={RUN_LOCAL} {...out}>
            Run it locally ↗
          </a>
        </div>
        <p className="fine">The extension connects sites on your computer to your wallet. It holds no keys.</p>
        <p className="fine">
          Android neckbeard? <a href="/android">Sideload the APK.</a>
        </p>
      </div>
    </div>
  );
}

/** The stores' own badges, each straight to its page, and one of ours for a copy on your own computer (Austin 11-30:
 * people know a badge goes right to the store). The artwork is the stores', unchanged, served from here. */
export function Badges() {
  const out = { target: "_blank", rel: "noopener noreferrer" };
  const h = 40;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
      <a href={APP_STORE} {...out} style={{ lineHeight: 0 }}>
        <img src="/brand/app-store.svg" alt="Download on the App Store" height={h} />
      </a>
      <a href={CHROME_STORE} {...out} style={{ lineHeight: 0 }}>
        <img src="/brand/chrome-web-store.png" alt="Available in the Chrome Web Store" height={h} />
      </a>
      <a href={RUN_LOCAL} {...out} style={{ lineHeight: 0 }} aria-label="Open source: run it locally">
        <svg height={h} viewBox="0 0 124 40" role="img">
          <rect x=".5" y=".5" width="123" height="39" rx="6.5" fill="#000" stroke="#a6a6a6" />
          <path d="M10 13l7 7-7 7M20 28h9" fill="none" stroke="#3ad15f" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
          <text x="37" y="15.5" fill="#fff" fontSize="8.5" fontWeight="500">Open source</text>
          <text x="37" y="30" fill="#fff" fontSize="14.5" fontWeight="600" letterSpacing="-.3">Run it locally</text>
        </svg>
      </a>
      {/* not on Google Play yet: our own badge, to the install file */}
      <a href="/android" style={{ lineHeight: 0 }} aria-label="Android: get the APK">
        <svg height={h} viewBox="0 0 124 40" role="img">
          <rect x=".5" y=".5" width="123" height="39" rx="6.5" fill="#000" stroke="#a6a6a6" />
          <path d="M9 27a10 10 0 0 1 20 0z" fill="#3ddc84" />
          <path d="M12.5 13.5l2.6 4.2M25.5 13.5l-2.6 4.2" fill="none" stroke="#3ddc84" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="14.6" cy="22.6" r="1.2" fill="#000" />
          <circle cx="23.4" cy="22.6" r="1.2" fill="#000" />
          <text x="37" y="15.5" fill="#fff" fontSize="8.5" fontWeight="500">Android</text>
          <text x="37" y="30" fill="#fff" fontSize="14.5" fontWeight="600" letterSpacing="-.3">Get the APK</text>
        </svg>
      </a>
    </div>
  );
}
