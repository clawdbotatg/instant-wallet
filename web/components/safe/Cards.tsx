"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { type Address, encodeFunctionData, parseAbi } from "viem";
import { usd } from "@/lib/format";
import { REVERSE_REGISTRAR, ourLabel } from "@/lib/names";
import { siteGas } from "@/lib/safe/connect";
import { type FeeToken, type Prepared, ownerSigners, prepareOwners, signThenQueue } from "@/lib/safe/send";
import type { ChainState, SafeAccount } from "@/lib/safe/state";
import { askCard } from "@/lib/safeapps";
import { RemoveX } from "../bits";
import { useRequote } from "./Progress";

/**
 * Home's one card, between Deposit / Apps and the coins (docs/CARDS.md): one thing to do onchain, on behalf of an app.
 * Built in, never sold, taps never counted. The app's logo, `say` (six words at most: same-check), one dark button,
 * the ✕. `name`: the part of `say` that stands out, in the call-to-action green (Austin 12-22). The control says it, not a sentence (EXPECTATIONS, Words).
 */
function HomeCard({ icon, say, name, go, onGo, onNo }: { icon: string; say: string; name?: string; go: string; onGo: () => void; onNo: () => void }) {
  return (
    <div className="card home-card">
      <div className="row">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={icon} alt="" width={36} height={36} />
        <b className="grow">
          {name && say.includes(name) ? (
            <>
              {say.slice(0, say.indexOf(name))}
              <span className="home-card-name">{name}</span>
              {say.slice(say.indexOf(name) + name.length)}
            </>
          ) : (
            say
          )}
        </b>
        <RemoveX label="No thanks" onClick={onNo} />
      </div>
      <button className="btn btn-dark wide" onClick={onGo}>
        {go}
      </button>
    </div>
  );
}

const LATER_MS = 8_000;
/** Right after the ✕, in the card's place: where to find it later. A tap opens it. The ring runs out, then it's gone. */
function LaterCard({ icon, app, onOpen, onEnd }: { icon: string; app: string; onOpen: () => void; onEnd: () => void }) {
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    const t = setTimeout(() => end.current(), LATER_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <button className="card home-card later" onClick={onOpen}>
      <span className="row">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={icon} alt="" width={36} height={36} />
        <span className="grow">
          Changed your mind? <b style={{ whiteSpace: "nowrap" }}>Apps → {app}</b>
        </span>
        <svg className="ring" viewBox="0 0 24 24" width={28} height={28} aria-hidden>
          <circle cx={12} cy={12} r={9} pathLength={1} style={{ animationDuration: `${LATER_MS}ms` }} />
        </svg>
      </span>
    </button>
  );
}

/** What this browser remembers of a card: how often it was closed, when last, and when its transaction went out. */
type Kept = { no: number; at: number; sent?: number };
const DAY = 86_400_000;
const load = (k: string): Kept => {
  try {
    return { no: 0, at: 0, ...JSON.parse(localStorage.getItem(k) || "{}") };
  } catch {
    return { no: 0, at: 0 };
  }
};
const save = (k: string, v: Kept) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {}
};
/** Closed once: back after 3 days. Twice: gone (Austin 12-22). Just sent: not offered again while it lands. */
const quiet = (v: Kept) => v.no >= 2 || (v.no === 1 && Date.now() - v.at < 3 * DAY) || (!!v.sent && Date.now() - v.sent < 600_000);

const MAX_FEE_USD = 1; // over this the card waits for cheaper gas

/**
 * "Show atg.inst.eth in other apps": ENS's address → name record, which only the wallet can set (docs/NAMES.md). One
 * transaction on Ethereum, on the same signing card as a site's; the wallet pays the usual fee. Shown only when the
 * record isn't this name yet, the wallet can pay, and the fee is small. A wallet with an ENS name of its own: never.
 */
export function OnchainCard({ account, state, name, feeToken, funds, onApp }: { account: SafeAccount; state: ChainState; name: string; feeToken: FeeToken; funds: string; onApp: () => void }) {
  const key = `iws.card.onchain.${account.address.toLowerCase()}.${name}`;
  const [kept, setKept] = useState<Kept | null>(null);
  const [wanted, setWanted] = useState(false); // the chain says another name, or none
  const [closed, setClosed] = useState(false); // the ✕ was just tapped
  const [p, setP] = useState<Prepared | null>(null);
  const calls = useMemo(() => [{ to: REVERSE_REGISTRAR, value: 0n, data: encodeFunctionData({ abi: parseAbi(["function setName(string name)"]), functionName: "setName", args: [name] }) }], [name]);
  useEffect(() => setKept(load(key)), [key]);
  const off = !kept || quiet(kept);

  useEffect(() => {
    setWanted(false);
    if (off) return;
    let live = true;
    fetch(`/api/names?address=${account.address}&onchain=1`)
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        // not read: undefined, and nothing is offered
        if (live && j && j.onchain !== undefined) setWanted(j.onchain === null || (j.onchain !== name && !!ourLabel(j.onchain)));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [account.address, name, off]);

  // the fee, from the real transaction: it throws when the wallet can't pay, and then there is no card
  useEffect(() => {
    setP(null);
    if (!wanted) return;
    let live = true;
    (async () => {
      const dappGas = await siteGas(1, account.address, calls);
      const made = await prepareOwners({ account, state, calls, signers: ownerSigners(state, account, !signThenQueue(state, account)), feeToken, dappGas });
      if (live) setP(made);
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [wanted, calls, funds, feeToken, state.deployed]); // eslint-disable-line react-hooks/exhaustive-deps
  useRequote(p, setP, off);

  const fee = p && !p.opts.self ? Number(p.fee.feeUsdc) / 1e6 : null;
  if (closed) return <LaterCard icon="/apps/ens.svg" app="ENS" onOpen={() => (setClosed(false), onApp())} onEnd={() => setClosed(false)} />;
  if (off || !wanted || fee === null || fee > MAX_FEE_USD) return null;
  const keep = (v: Kept) => (save(key, v), setKept(v));
  return (
    <HomeCard
      icon="/apps/ens.svg"
      say={`Show ${name} in other apps`}
      name={name}
      go={`Set onchain ~${usd(fee)}`}
      onGo={() =>
        askCard({ name: "ENS", url: "https://ens.domains", icon: "/apps/ens.svg" }, 1, calls as { to: Address; value: bigint; data: `0x${string}` }[]).then(
          () => keep({ ...kept!, sent: Date.now() }),
          () => {}, // Reject: the card stays
        )
      }
      onNo={() => (setClosed(true), keep({ no: kept!.no + 1, at: Date.now() }))}
    />
  );
}
