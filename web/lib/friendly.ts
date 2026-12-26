import { walletAppBrowser } from "./passkey";

/** An error as words a person can read. */
export function friendly(e: any): string {
  const m = String(e?.shortMessage || e?.message || e);
  if (e?.name === "TimeoutError") return "It took too long. Try again."; // before "abort": its message is "aborted due to timeout"
  // "cancelled" / "aborted", never a bare "cancel": "A recovery is running. Cancel it…" is a real error, and so is a
  // wedgie's or a node's whose words happen to hold "abort"
  if (/NotAllowedError|AbortError|\bcancell?ed\b|\baborted\b/i.test(m + " " + (e?.name ?? ""))) {
    const app = e?.blocked && walletAppBrowser();
    if (app) return `Passkeys don't work inside ${app}'s browser. Open this page in Safari or Chrome.`;
    return "Cancelled.";
  }
  return m.length > 220 ? `${m.slice(0, 220)}…` : m;
}
