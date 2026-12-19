"use client";

import { useEffect, useState } from "react";
import { zeroAddress } from "viem";
import { feeText } from "@/lib/format";
import { chainById, nativeSymbol } from "@/lib/chains";
import { bio } from "@/lib/passkey";
import { type Prepared, Shared, finishOwners, ownerSigners, prepareOwners, signerLabel } from "@/lib/safe/send";
import { UPGRADE_CHAINS, canUpdate, canUpgrade, othersAlone, outdated, partly, prepareUpgrade, upgraded } from "@/lib/safe/pq/upgrade";
import { type ChainState, type SafeAccount, hasPasskey } from "@/lib/safe/state";
import type { Asset } from "@/lib/types";
import { Net, TimedBar, Words, stageLabel } from "../bits";
import { friendly } from "@/lib/friendly";
import { ErrorLine } from "./WedgieButton";

/**
 * One network's post-quantum upgrade (lib/safe/pq/upgrade.ts, docs/PQ.md): the wallet's owner, the passkey's signer,
 * is swapped for one that needs the passkey AND a post-quantum key. Same wallet, same address. Two Face IDs: the
 * first makes the key and shows it can sign, the second is the wallet's own signature on the change, like any
 * other change in Settings (the Fee and Signed by rows, Sign, then a bar until the chain shows it).
 *
 * A wallet upgraded on an older build of the verifier gets Update: the same two Face IDs, one more owner swap, to
 * the both-keys signer on the newest build (the gear on Home has a red mark until it is done).
 */
export function PQUpgrade({ account, st, assets, onRefresh, onPoll, toast }: { account: SafeAccount; st: ChainState | undefined; assets: Asset[]; onRefresh: () => void; onPoll: () => void; toast: (m: string) => void }) {
  const [busy, setBusy] = useState<"key" | "sign" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState<Prepared | null>(null);
  const [wait, setWait] = useState<number | null>(null);
  const old = outdated(st); // upgraded, on an older build of the verifier
  const isOn = upgraded(st) && !old;
  const update = canUpdate(account, st);
  const more = !!st && st.owners.length > 1; // other signers: they keep signing alone, so the status is yellow
  const NOT_YET = "Not yet for a wallet with a daily limit, or one that needs two signatures.";
  const title = old ? "Update post-quantum" : "Upgrade to post-quantum";

  // sent: refresh until the chain read shows the new owner
  useEffect(() => {
    if (wait === null || busy) return;
    if (isOn) {
      setWait(null);
      toast("Done");
      onRefresh();
      return;
    }
    const since = Date.now();
    const t = setInterval(() => (Date.now() - since > wait + 45_000 ? setWait(null) : onPoll()), 2_000);
    return () => clearInterval(t);
  }, [wait, isOn, busy, onRefresh, onPoll, toast]);

  if (!st || !hasPasskey(account) || account.watch || !UPGRADE_CHAINS.includes(st.chainId)) return null;
  const chainId = st.chainId;
  const usdcAddr = chainById(chainId)?.usdc?.toLowerCase();
  const haveUsdc = assets.some(a => a.chainId === chainId && a.asset.toLowerCase() === usdcAddr && BigInt(a.balance) >= (chainId === 1 ? 10_000_000n : 1_000_000n));
  const haveEth = assets.some(a => a.chainId === chainId && a.asset === zeroAddress && BigInt(a.balance) > 0n);

  // the first Face ID, straight from the tap: the key, and the new owner's first signature
  async function start() {
    if (!st) return;
    setBusy("key");
    setError(null);
    try {
      const { pq, calls } = await prepareUpgrade(account, st);
      setReady(await prepareOwners({ account, state: st, calls, signers: ownerSigners(st, account), feeToken: haveUsdc || !haveEth ? "usdc" : "eth", setup: true, pq, label: title }));
    } catch (e: any) {
      setError(friendly(e));
    } finally {
      setBusy(null);
    }
  }

  // the second: the wallet's own signature on the change
  async function sign() {
    if (!ready) return;
    setBusy("sign");
    setError(null);
    const ms = 2 * (chainById(chainId)?.chain.blockTime ?? 2_000) + 5_000;
    ready.opts.onStage = s => s === "sending" && setWait(ms);
    try {
      await finishOwners(ready);
      setReady(null);
      onRefresh();
    } catch (e: any) {
      setWait(null);
      setReady(null);
      if (!(e instanceof Shared)) setError(friendly(e));
    } finally {
      setBusy(null);
    }
  }

  const fee = ready && feeText(ready.fee, ready.opts.feeToken, nativeSymbol(chainId));
  return (
    <>
      {wait !== null ? (
        <div className="stack" style={{ gap: 6 }}>
          <p className="fine">{busy ? stageLabel("sending") : <>Waiting for <Net chainId={chainId} />…</>}</p>
          <TimedBar ms={wait} />
        </div>
      ) : ready ? (
        <div className="stack" style={{ gap: 8 }}>
          <b>{title}</b>
          <p className="fine">
            {old ? <>Same wallet, same address, same keys. On <Net chainId={chainId} /> it moves to the newest post-quantum check. Not audited yet.</> : <>Same wallet, same address. On <Net chainId={chainId} /> {more ? <>{bio()} will need a post-quantum key too. Your other signers still sign alone.</> : <>it will need {bio()} and a post-quantum key for every send.</>} Not audited yet.</>}
          </p>
          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", gap: 12 }}>
              <span>Fee</span>
              <span>{fee}</span>
            </div>
            <div className="row" style={{ justifyContent: "space-between", gap: 12 }}>
              <span>Signed by</span>
              <span><Words text={signerLabel(account, ready.opts.state, ready.opts.signers)} /></span>
            </div>
          </div>
          <button className="btn btn-green wide" onClick={sign} disabled={!!busy}>
            {busy ? stageLabel("signing") : "Sign"}
          </button>
          <button className="btn wide" disabled={!!busy} onClick={() => setReady(null)}>
            Cancel
          </button>
        </div>
      ) : busy === "key" ? (
        <div className="stack" style={{ gap: 6 }}>
          <p className="fine">{old ? "Making your post-quantum key again…" : "Making your post-quantum key…"}</p>
          <TimedBar ms={6_000} />
        </div>
      ) : (
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <p>
            {isOn && partly(st) ? <>Post-quantum: <b>Partly</b>. {othersAlone(st!) ? "Your other signers still sign alone." : "Allowances are on: a wallet you gave one takes it with a normal key."}</>
              : isOn ? <>Post-quantum: <b>On</b></>
              : update ? <>Post-quantum: <b>On</b>. A newer check is out.</>
              : old ? `A newer check is out. ${NOT_YET}`
              : canUpgrade(account, st) ? (more ? <>Adds a post-quantum key to {bio()}. Your other signers still sign alone.</> : <>{bio()} and a post-quantum key sign every send.</>)
              : NOT_YET}
          </p>
          {(update || (!old && !isOn && canUpgrade(account, st))) && (
            <button className="btn btn-green btn-sm" aria-label={title} onClick={start} disabled={!!busy}>
              {update ? "Update" : "Upgrade"}
            </button>
          )}
        </div>
      )}
      {error && <ErrorLine text={error} />}
    </>
  );
}
