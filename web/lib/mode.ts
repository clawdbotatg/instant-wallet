import { isLocal, noExt, ownBeacon } from "./local";

/**
 * The wallet's two modes (docs/MODES.md):
 *   mountain  "mountain man": as CROPS as it gets. Check everything, trust no server, pay what that costs
 *             (more node calls, slower, a red screen when a proof can't be had). The default on a copy on your
 *             own computer: the calls go to your own node.
 *   bro       "finance bro": smooth first. Cypherpunk where it's free, never at the cost of our rate limits
 *             or a slow screen. The default on instantwallet.io and in the app.
 * The place is the mode (Austin 12-11: running it locally already says "do it all here, leak nothing"). There is no
 * switch for it. In mountain man mode proving is not a switch either: it is on wherever it can be had.
 * iws.mode in this browser overrides the place, for tests only (a dev server is a local copy).
 * A new setting that trades smooth for checked: read its default from here, never from isLocal().
 */
export type Mode = "mountain" | "bro";
const KEY = "iws.mode";
const byPlace = (): Mode => (isLocal() ? "mountain" : "bro");
export function mode(): Mode {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "mountain" || v === "bro") return v;
  } catch {}
  return byPlace();
}
export const mountain = () => mode() === "mountain";
/** Mountain man: proving in this browser (balances, the signing preview) is on. While No external
 * traffic is on, only on a network whose proofs come from your own node (ownBeacon): elsewhere a proof needs a
 * prover, and Colibri's is outside (set your own prover: lib/safe/sim.ts lightOn). */
export const proveByDefault = (chainId?: number) => mountain() && (!noExt() || (chainId !== undefined && !!ownBeacon(chainId)));
