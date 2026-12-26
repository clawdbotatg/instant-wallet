import { NextResponse } from "next/server";
import { dailySummary } from "@/lib/rpcWatch";
import { forget, getContacts, notify, once, recoveryText, running, stash, wallets } from "@/lib/alerts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const HOLD = 120;
const KEEP = 120 * 24 * 3600; // longer than the longest wait (60 days)

/**
 * The recovery watcher: every listed wallet, every chain. Hit every 5 minutes (.github/workflows/alerts.yaml).
 * Open to anyone: each alert goes out once (per recovery, and once more in its last day), and a run at most every
 * 50 s, so an extra hit only checks sooner.
 * An alert that reached nobody (every channel failed) isn't marked sent: the next run sends it again. That, or a chain
 * that couldn't be read, answers 500, so the workflow goes red.
 */
export async function GET() {
  if (!(await once("run", 50))) return NextResponse.json({ skipped: "ran under 50 s ago" });
  await dailySummary().catch(() => {}); // yesterday's RPC use, once a day (lib/rpcWatch.ts)
  const list = await wallets();
  const now = Math.floor(Date.now() / 1000);
  const sent: string[] = [];
  const missed: string[] = [];
  const unread: string[] = []; // chains that couldn't be read this run
  const errors: string[] = [];
  const found = await running(list, unread);
  errors.push(...unread);
  for (const r of found) {
    const id = `${r.chainId}:${r.wallet.toLowerCase()}:${r.executeAfter}`;
    const soon = r.executeAfter - now < 24 * 3600;
    // the first alert, then a last one in its final day (a recovery that starts with < 1 day left gets one)
    // held for 2 minutes, kept once it got through: a run that dies half way doesn't leave it marked sent
    const fresh = await once(`sent:${id}`, HOLD);
    const last = soon && !fresh && (await once(`soon:${id}`, HOLD));
    if (!fresh && !last) continue;
    const { subject, text } = recoveryText(r, !fresh);
    const reached = { n: 0 };
    const errs = await notify(r.wallet, await getContacts(r.wallet), subject, text, reached).catch(e => [String(e)]);
    errors.push(...errs);
    if (errs.length && !reached.n) {
      // nobody got it: try again next run. (One channel down while another works is not retried: no repeats.)
      await forget(fresh ? `sent:${id}` : `soon:${id}`).catch(() => {});
      missed.push(id);
    } else {
      await stash(fresh ? `sent:${id}` : `soon:${id}`, "1", KEEP);
      if (fresh && soon) await stash(`soon:${id}`, "1", KEEP).catch(() => {}); // first seen in its last day: that one alert is both
      sent.push(id);
    }
  }
  // this answer is public (anyone can ask, and the workflow's log is open): a mail server's refusal can name an address
  const safe = errors.map(e => e.replace(/[^\s<>"']+@[^\s<>"']+/g, "(address)"));
  return NextResponse.json({ wallets: list.length, sent, missed, errors: safe }, { status: missed.length || unread.length ? 500 : 200 });
}
