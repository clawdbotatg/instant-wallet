import { APP_STORE, CHROME_STORE, RUN_LOCAL } from "@/lib/install";

/** /install: every way to get Instant Wallet, in the welcome page's colors (Austin 11-30): the iPhone app green, the
 * extension dark gray, this browser white, Run it locally the small red one. The same on every device. */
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
          <a className="pill stop" style={{ justifySelf: "center" }} href={RUN_LOCAL} {...out}>
            Run it locally ↗
          </a>
        </div>
        <p className="fine">The extension connects sites on your computer to your wallet. It holds no keys.</p>
      </div>
    </div>
  );
}
