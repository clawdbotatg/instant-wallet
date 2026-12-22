/**
 * A copy of the wallet running on your own computer (README: "Run it fully local"): local.instantwallet.io,
 * localhost or 127.0.0.1. Our site never is one.
 */
export const isLocalHost = (host: string) => /^(local\.instantwallet\.io|localhost|127\.0\.0\.1)$/.test(host);
export const isLocal = () => typeof window !== "undefined" && isLocalHost(window.location.hostname);

/** A request to a copy on your own computer (never our site). It skips the extras that would see your IP and that
 * your node can't stand in for: ENS avatar hosts, LI.FI.
 *
 * The Host header alone is not proof: anyone can send "Host: localhost" to a copy that's on the internet, and a local
 * copy fetches the node its page names (review 12-12). So the server must be started as one: run-local.sh sets
 * IW_LOCAL=1 (a dev server counts too). The Host check stays, for a page elsewhere that points its name at you. */
export const fromLocalCopy = (req: { headers: Headers }) =>
  !process.env.VERCEL && (process.env.IW_LOCAL === "1" || process.env.NODE_ENV !== "production") && isLocalHost((req.headers.get("host") || "").split(":")[0]);

/** The header a local copy's page sends its Settings → Your node in (chains.ts relayHeaders). */
export const NODE_HEADER = "x-iw-node";
/**
 * Settings → Your node, from a request to a copy on your own computer: its relay sends there (a .onion over Tor).
 * Never on our site: there it would let anyone point our relay at any URL.
 */
export function nodeOf(req: { headers: Headers }): string | undefined {
  if (!fromLocalCopy(req)) return undefined;
  const u = req.headers.get(NODE_HEADER)?.trim();
  return u && /^https?:\/\/[^\s]+$/.test(u) ? u : undefined;
}

/**
 * Settings → No external traffic (server: lib/noext.ts), as this page knows it: the networks you have a node for, or
 * null when it's off (and always on our site). Kept in this browser so the page starts with only those networks.
 */
const NOEXT = "iws.noext";
export function noExt(): { chains: number[] } | null {
  if (!isLocal()) return null;
  try {
    const v = JSON.parse(localStorage.getItem(NOEXT) || "null");
    return v && Array.isArray(v.chains) ? v : null;
  } catch {
    return null;
  }
}
/**
 * The networks where this copy reaches your node's consensus side too (run-local.sh: BEACON_URL_<chainId>): there the
 * light client builds its own proofs from your node, through this copy, and asks no prover (lib/safe/light.ts).
 * Never on our site.
 */
const BEACON = "iws.beacon";
export function ownBeacon(chainId: number): string | undefined {
  if (!isLocal()) return undefined;
  try {
    return (JSON.parse(localStorage.getItem(BEACON) || "[]") as number[]).includes(chainId) ? `${window.location.origin}/api/beacon/${chainId}` : undefined;
  } catch {
    return undefined;
  }
}
/** Ask this copy whether it's on (each page load; Settings flips it): a change reloads the page into the new mode.
 * byDefault (the page load passes lib/mode.ts mountain()): what it is when no one set it by hand. Mountain man mode
 * turns it on wherever you have a node of your own; finance bro leaves it off. */
export async function syncNoExt(set?: boolean, byDefault?: boolean): Promise<string | undefined> {
  if (!isLocal()) return;
  const post = (body: object) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  let r = await fetch("/api/local/noext", set === undefined ? { cache: "no-store" } : post({ on: set }))
    .then(r => r.json())
    .catch(() => null);
  if (!r || r.error) return r?.error ?? "No answer.";
  const want = !!byDefault && Array.isArray(r.chains) && r.chains.length > 0;
  if (set === undefined && byDefault !== undefined && !r.hand && !!r.on !== want) {
    const d = await fetch("/api/local/noext", post({ on: want, auto: true }))
      .then(r => r.json())
      .catch(() => null);
    if (d && !d.error) r = d;
  }
  try {
    localStorage.setItem(BEACON, JSON.stringify(Array.isArray(r.beacon) ? r.beacon : []));
  } catch {}
  const now = r.on ? JSON.stringify({ chains: r.chains }) : "null";
  if (now === JSON.stringify(noExt())) return;
  try {
    localStorage.setItem(NOEXT, now);
  } catch {}
  location.reload();
}
/** A picture from elsewhere, while No external traffic is on: through this copy, over Tor (app/api/local/img). */
export const viaHome = (u: string | undefined): string | undefined =>
  u && noExt() && /^https?:\/\//.test(u) && !u.startsWith(location.origin) ? `/api/local/img?u=${encodeURIComponent(u)}` : u;
