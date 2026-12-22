import { inApp } from "./install";
import { onrampChallenge } from "./onramp";
import { assertChallenge } from "./passkey";
import type { SafeAccount } from "./safe/state";

export type BuyCoin = "USDC" | "ETH";

/** The passkey, then Coinbase's link for this coin and these dollars. `onSigned`: the passkey is done, the link is being made. */
export async function coinbaseLink(account: SafeAccount, asset: BuyCoin, dollars: number, onSigned: () => void): Promise<string> {
  const ts = Math.floor(Date.now() / 1000);
  const a = await assertChallenge(account.credentialId, onrampChallenge(account.address, asset, ts));
  onSigned();
  const hex = (u: Uint8Array) => "0x" + Array.from(u, b => b.toString(16).padStart(2, "0")).join("");
  const j = await fetch("/api/onramp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      address: account.address,
      asset,
      dollars,
      ts,
      qx: account.qx,
      qy: account.qy,
      r: a.r,
      s: a.s,
      authenticatorData: hex(a.authenticatorData),
      clientDataJSON: new TextDecoder().decode(a.clientDataJSON),
    }),
  }).then(r => r.json());
  if (!j.url) throw new Error(j.error || "Coinbase didn't answer");
  return j.url;
}

/**
 * Buy in its own window (a tab on a phone), so the wallet is never the page that leaves (Austin 12-22: Coinbase never
 * sent him back and the wallet was gone). It opens on the tap itself, on our /buy page, which asks the passkey and goes
 * on to Coinbase: a window opened after the passkey is blocked by Safari. False: go from here instead. That is the
 * installed app and a home-screen icon, where the phone opens Coinbase over the wallet by itself, or a blocked window.
 */
export function openBuyWindow(asset: BuyCoin, dollars: number): boolean {
  if (inApp() || (matchMedia("(display-mode: standalone)").matches && matchMedia("(pointer: coarse)").matches)) return false;
  const w = 480, h = 780;
  const at = `left=${Math.round(window.screenX + (window.outerWidth - w) / 2)},top=${Math.round(window.screenY + Math.max(0, (window.outerHeight - h) / 2))}`;
  return !!window.open(`/buy?asset=${asset}&dollars=${dollars}`, "_blank", `popup,width=${w},height=${h},${at}`);
}
