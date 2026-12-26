import { tooMany, tooManyOf } from "@/lib/limit";
import { NextRequest, NextResponse } from "next/server";
import { getAddress, isAddress } from "viem";
import { type Contacts, type Signed, authorize, channels, getContacts, masked, changeContacts, notify, pushHost, stash } from "@/lib/alerts";

export const dynamic = "force-dynamic";

/**
 * A wallet's recovery alerts (lib/alerts.ts).
 *   GET  ?wallet                      → { channels: which are set up here, contacts: what is on (no email address: anyone can ask) }
 *   POST { wallet, change, sig }      → change is a JSON string the passkey signed:
 *        {op:"email", email} · {op:"email-off"} · {op:"telegram"} (→ { link }) · {op:"telegram-off"} ·
 *        {op:"push", sub} · {op:"push-off", endpoint} · {op:"test"}
 * Taking a contact away (or swapping the email) tells the old contacts first.
 */
export async function GET(req: NextRequest) {
  if (await tooMany(req, "alerts-get", 600, 3600)) return Response.json({ error: "Too many. Wait a bit." }, { status: 429 }); // paid reads, per IP (audit 11-13, IW-6)
  const w = req.nextUrl.searchParams.get("wallet") ?? "";
  if (!isAddress(w)) return NextResponse.json({ error: "wallet?" }, { status: 400 });
  return NextResponse.json({ channels: channels(), contacts: masked(await getContacts(getAddress(w)), true) });
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => null);
  if (!b || !isAddress(b.wallet) || typeof b.change !== "string" || b.change.length > 4000 || !b.sig) return NextResponse.json({ error: "bad request" }, { status: 400 });
  // signing in here is free (any never-used wallet's own key), so the caller is limited first (audit 11-13)
  if (await tooMany(req, "alerts", 30, 3600)) return NextResponse.json({ error: "Too many. Try again later." }, { status: 429 });
  const wallet = getAddress(b.wallet);
  const bad = await authorize(wallet, b.change, b.sig as Signed, req.headers.get("host") || "");
  if (bad) return NextResponse.json({ error: bad }, { status: 403 });
  const ch = JSON.parse(b.change);
  const old = await getContacts(wallet);
  // what this change does to the saved contacts: run on a fresh read, under the wallet's lock (changeContacts)
  let edit: ((c: Contacts) => void) | undefined;
  // Only called when something really went (review 12-25: every push-off mailed the saved address, removed or not,
  // and signing in is free). And one address gets 10 of these a day: past that the other channels still hear.
  const removed = async (what: string) =>
    notify(
      wallet,
      old.email && (await tooManyOf("alertgone", old.email, 10, 86400)) ? { ...old, email: undefined } : old,
      "Your recovery alerts changed",
      `${what} on your Instant Wallet ${wallet}. If this wasn't you, someone has your passkey: check your signers in the app.`,
    );
  let link: string | undefined;
  switch (ch.op) {
    case "email": {
      const email = String(ch.email ?? "").trim().toLowerCase();
      if (!EMAIL.test(email)) return NextResponse.json({ error: "That email doesn't look right." }, { status: 400 });
      if (!channels().email) return NextResponse.json({ error: "Email alerts aren't set up on this server yet." }, { status: 503 });
      // one address gets a few mails a day from here, whoever asks: this route can't be used to mail-bomb someone
      if (await tooManyOf("alertmail", email, 5, 86400)) return NextResponse.json({ error: "That address got enough mail from us today. Try tomorrow." }, { status: 429 });
      if (old.email && old.email !== email) await removed(`The alert email was changed to ${email}`);
      edit = c => void (c.email = email);
      break;
    }
    case "email-off":
      if (old.email) await removed("Email alerts were turned off");
      edit = c => void delete c.email;
      break;
    case "telegram": {
      if (!channels().telegram) return NextResponse.json({ error: "Telegram alerts aren't set up on this server yet." }, { status: 503 });
      const code = crypto.randomUUID().replace(/-/g, "");
      await stash(`tg:${code}`, wallet, 3600);
      link = `https://t.me/${process.env.TELEGRAM_BOT_NAME}?start=${code}`;
      break;
    }
    case "telegram-off":
      if (old.telegram) await removed("Telegram alerts were turned off");
      edit = c => void delete c.telegram;
      break;
    case "push": {
      const sub = ch.sub;
      if (!pushHost(sub?.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) return NextResponse.json({ error: "bad push subscription" }, { status: 400 });
      edit = c => void (c.push = [...(c.push ?? []).filter(p => p.endpoint !== sub.endpoint), { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }].slice(-8));
      break;
    }
    case "push-off":
      if (old.push?.some(p => p.endpoint === ch.endpoint)) await removed("Notifications were turned off on a device");
      edit = c => void (c.push = (c.push ?? []).filter(p => p.endpoint !== ch.endpoint));
      break;
    case "test":
      if (old.email && (await tooManyOf("alertmail", old.email, 5, 86400))) return NextResponse.json({ error: "That address got enough mail from us today. Try tomorrow." }, { status: 429 });
      break;
    default:
      return NextResponse.json({ error: "unknown change" }, { status: 400 });
  }
  const change = edit;
  const c: Contacts = change ? await changeContacts(wallet, c => (change(c), void (c.at = Date.now()))) : old;
  // a new contact (or a test) gets a message now: you see it works
  let errors: string[] = [];
  const fresh: Contacts =
    ch.op === "test" ? c : ch.op === "email" ? { email: c.email } : ch.op === "push" ? { push: c.push?.slice(-1) } : {};
  if (fresh.email || fresh.telegram || fresh.push?.length)
    errors = await notify(wallet, fresh, "Recovery alerts are on", `If anyone starts a recovery on your Instant Wallet ${wallet}, you'll hear about it here.`);
  return NextResponse.json({ ok: true, link, errors, contacts: masked(c) });
}
