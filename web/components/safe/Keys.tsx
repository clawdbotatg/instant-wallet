"use client";

import { inApp } from "@/lib/install";
import { recoveryChecked } from "./RecoveryAlert";
import { RpcSetting } from "./RpcSetting";
import { LocalRelay } from "./LocalRelay";
import { LocalIndexer } from "./LocalIndexer";
import { NoExternal } from "./NoExternal";
import { LocalOff } from "./LocalOff";
import { isLocal } from "@/lib/local";
import { isPQ } from "@/lib/pq";
import { UPGRADE_CHAINS, outdated, partly, upgraded } from "@/lib/safe/pq/upgrade";
import { pqWedgieOwner } from "@/lib/safe/pq/lean";
import { PQUpgrade } from "./PQUpgrade";
import { useFeatures } from "@/lib/features";
import { SimSetting } from "./SimSetting";
import { ModeSetting } from "./ModeSetting";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type Address, type Hex, encodeFunctionData, formatUnits, zeroAddress } from "viem";
import { brainKey, isXdai, oldBurnerKey } from "@/lib/brand";
import { claimKey } from "@/lib/claim";
import { HOME_CHAIN, chainById, moneyChain, explorerAddress, ETH, nativeSymbol, publicClient } from "@/lib/chains";
import { amount, short, feeText, usd } from "@/lib/format";
import { DAO, FEE_ALLOWANCE, RECOVERY_14D, RECOVERY_60D, VERIFIERS, VERIFIERS_SLOT2 } from "@/lib/safe/config";
import { type Call, DEFAULT_BUDGET, abi, signerAddress, budgetCalls, deploySignerCall, guardianListCalls, recoveryLayoutCalls, selfCall } from "@/lib/safe/core";
import { openTx } from "@/lib/safe/share";
import { type FeeToken, type Prepared, Shared, type Signer, canSign, finishOwners, keepUnsigned, feeApartCalls, howSigns, ownerSigners, prepareOwners, signerLabel, usesWedgie } from "@/lib/safe/send";
import { type ChainState, type SafeAccount, type SignerInfo, daoDays, hasPasskey, keyFromCode, loadSigners, signerGroups, signersKey, loadWalletName, passkeyHome, readChain, rememberHome, saveSigner, wedgieHome, wedgieSigners, shownAs, onChain } from "@/lib/safe/state";
import { Wedgie, wedgieSupported } from "@/lib/safe/wedgie";
import type { Asset } from "@/lib/types";
import { WhatItDoes } from "./WhatItDoes";
import { callsOf } from "@/lib/safe/describe";
import { Net, AddressInput, ChainIcon, CopyIcon, BioIcon, BioSigner, Blockie, CopyAddress, CopyLink, PencilIcon, RemoveX, Sheet, TimedBar, Who, Words, copy, stageLabel } from "../bits";
import { Alerts } from "./Alerts";
import { ChainSelect } from "./Pick";
import { ChainLimit } from "./Limits";
import { friendly } from "@/lib/friendly";
import { publishFriend } from "@/lib/friends";
import { ErrorLine, WedgieIcon, WedgiePanel } from "./WedgieButton";
import { bio } from "@/lib/passkey";

/**
 * Settings, per chain (each chain's Safe is its own). A plain Safe multisig (Austin 10-28: no kinds of signer):
 *   Signers     any addresses, M of N, add / remove / change M. How each one signs is worked out per address
 *               (lib/safe/send.ts howSigns): this phone's Face ID, the wedgie (one signer; older wallets have it
 *               twice), or a browser wallet.
 *   Daily limit what Face ID alone can send once M > 1 (Zodiac Roles); set up when M goes past 1.
 *   Recovery    the DAO, when too many signers are lost: 7 days, or 60. Plus your own guardians, if you add any
 *               (14 days). You can cancel a recovery in that time.
 */
export function Keys({
  account: account0,
  states,
  assets,
  toast,
  onAccount,
  onRefresh,
  onPoll,
  onFund,
  onShare,
}: {
  account: SafeAccount;
  states: ChainState[];
  assets: Asset[];
  toast: (m: string) => void;
  onAccount: (a: SafeAccount) => void;
  onRefresh: () => Promise<void> | void;
  /** the keys only, for the 2 s poll while a change lands (onRefresh also re-reads all of Activity) */
  onPoll: () => void;
  onFund: (chainId: number) => void;
  onShare: (chainId: number) => void; // Share crypto (QR / NFC card), on the network picked here
}) {

  const [chainId, setChainIdRaw] = useState(HOME_CHAIN);
  const features = useFeatures(); // no alert keys on this server (a copy on your own computer): no alerts box
  const [local, setLocal] = useState(false); // a copy on your own computer: its own settings (lib/local.ts)
  useEffect(() => setLocal(isLocal()), []);
  const [pqSite, setPqSite] = useState(false); // the staging site, where the post-quantum upgrade is offered
  useEffect(() => setPqSite(isPQ()), []);
  // default network = where the money is (most USD), until you pick one yourself
  const picked = useRef(false);
  const setChainId = (id: number) => {
    picked.current = true;
    setChainIdRaw(id);
  };
  useEffect(() => {
    if (picked.current || !assets.length) return;
    const best = moneyChain(assets);
    if (best) setChainIdRaw(best);
  }, [assets]);
  const [busy, setBusy] = useState<string | null>(null);
  // an error shows in the step whose button caused it, next to where you tapped
  const [error, setErrorRaw] = useState<{ what: string; msg: string } | null>(null);
  const [signerIn, setSignerIn] = useState<Address | null>(null);
  const [recEdit, setRecEdit] = useState(false); // recovery: one line until Edit / learn more
  const [guardIn, setGuardIn] = useState<Address | null>(null); // a guardian to add (Edit)
  const [guardKey, setGuardKey] = useState(0); // empties the guardian field after an add
  const [keysEdit, setKeysEdit] = useState(false); // signers: the list until Edit
  const [wedgieOpen, setWedgieOpen] = useState(false);
  const [wedgieAdd, setWedgieAdd] = useState(false); // the Add a wedgie sheet
  const [wedgieNeed, setWedgieNeed] = useState<number | null>(null); // signatures needed once the wedgie is on (null: same as now, e.g. 1 of 2)
  const [wedgieLook, setWedgieLook] = useState<{ tone: string; looking: boolean } | null>(null); // what the pill says
  const st = states.find(s => s.chainId === chainId);
  // as this network sees it: where the wallet was upgraded, its signer is the both-keys one
  const account = onChain(account0, chainId, st);
  const usdc = chainById(chainId)?.usdc?.toLowerCase();
  const haveUsdc = assets.some(a => a.chainId === chainId && a.asset.toLowerCase() === usdc && BigInt(a.balance) >= (chainId === 1 ? 10_000_000n : 1_000_000n));
  const haveEth = assets.some(a => a.chainId === chainId && a.asset === zeroAddress && BigInt(a.balance) > 0n);
  const feeToken: FeeToken = haveUsdc ? "usdc" : "eth";
  const canPay = haveUsdc || haveEth || assets.some(a => a.chainId === chainId && a.asset.toLowerCase() === usdc && BigInt(a.balance) > 0n);

  // the budget comes with the first second key (the wedgie; on older wallets maybe a hot wallet)
  // (with the fee's own allowance, so the relay's USDC fee doesn't come off the limit)
  const now = () => BigInt(Math.floor(Date.now() / 1000));
  // (no USDC on this chain: fees are in its native coin, there's no USDC fee to keep apart)
  const feeApart = async () => {
    const u = chainById(chainId)?.usdc;
    return u ? feeApartCalls(chainId, account.address, u, FEE_ALLOWANCE[chainId] ?? 1_000_000n, now()) : [];
  };
  // (never on a wallet opened by its address: the daily limit is an Instant Wallet's, set up for its own passkey)
  const budgetFirst = async (s: ChainState): Promise<Call[]> =>
    s.threshold <= 1 && !account.watch
      ? [
          ...budgetCalls(account.address, chainById(chainId)?.usdc, account.burnerSigner, { usdc: DEFAULT_BUDGET.usdc, eth: chainById(chainId)?.nativeBudget ?? DEFAULT_BUDGET.eth }, now(), {
            rolesDeployed: s.rolesDeployed,
            rolesEnabled: !!s.roles,
          }),
          ...(await feeApart()),
        ]
      : [];
  // the wedgie's recovery: the DAO on 60 days, your own address on 14 (never while a recovery runs: a guardian
  // change drops it)
  // (a chain without the 60-day module yet, HyperEVM: pairing leaves it as it is, the upgrade shows once it's there)
  const toLayout = async (s: ChainState): Promise<Call[]> => {
    if (s.modules.includes(RECOVERY_60D) || !s.has60) return [];
    if (s.recovery) throw new Error("A recovery is running. Cancel it or let it finish first.");
    if (!s.stored) throw new Error("Couldn't read the recovery address.");
    return recoveryLayoutCalls(account.address, s.modules, s.stored);
  };
  // a change the wedgie has to sign: connect it now, while this is still the tap (a port prompt needs one)
  const wedgieFor = async (s: ChainState, signers: Signer[]) => (usesWedgie(account, s, signers) && wedgieSupported() ? await Wedgie.connect() : null);

  // two taps: the first gets everything ready (MetaMask / the wedgie connect, the fee, the nonce); the second signs.
  // Face ID has to start straight from a tap: after a MetaMask popup or a network call, Safari and Chrome refuse it.
  // The confirm replaces the step's own button, in place.
  type Ready = { label: ReactNode; note?: ReactNode; p: Prepared; after?: () => void; close?: () => Promise<void>; settled?: (s: ChainState) => boolean };
  const [pending, setPending] = useState<({ what: string } & Ready) | null>(null);
  // the confirm can land below the fold (Austin: you couldn't tell there was a Yes to tap): scroll it to the middle
  const confirmRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pending) confirmRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [pending?.what]); // eslint-disable-line react-hooks/exhaustive-deps
  // once it's sent: a progress bar in the step until the chain read shows the change (block time + RPC lag, ~5-30 s)
  const [wait, setWait] = useState<{ what: string; chainId: number; since: number; ms: number; settled: (s: ChainState) => boolean } | null>(null);
  const waitSt = wait && states.find(s => s.chainId === wait.chainId);
  const waitDone = !!wait && !!waitSt && wait.settled(waitSt);
  useEffect(() => {
    if (!wait || busy) return;
    if (waitDone) {
      setWait(null);
      toast("Done");
      onRefresh();
      return;
    }
    const t = setInterval(() => {
      if (Date.now() - wait.since > wait.ms + 45_000) setWait(null);
      else onPoll();
    }, 2_000);
    return () => clearInterval(t);
  }, [wait, waitDone, busy, onRefresh, onPoll, toast]);

  // read the chain again before building a change: the page can be a block or a poll behind (a key that just
  // landed), and a tx built for the old threshold fails on chain (GS021)
  const fresh = async () => {
    if (!st) throw new Error("Still loading");
    const s = await readChain(chainId, account);
    onRefresh();
    return s;
  };

  async function prep(what: string, fn: () => Promise<Ready>) {
    setBusy(what);
    setErrorRaw(null);
    try {
      const r = await fn();
      // it needs more signatures than this device has: no confirm here (it offered Face ID only). The tx is made
      // now, on Home, and its page opens, where Face ID, the wedgie or a browser wallet each sign
      const w = keepUnsigned(r.p);
      if (w) {
        await r.close?.();
        openTx(w);
        return;
      }
      setPending({ what, ...r });
    } catch (e: any) {
      setErrorRaw({ what, msg: friendly(e) });
    } finally {
      setBusy(null);
    }
  }

  async function sign() {
    if (!pending) return;
    setBusy(pending.what);
    setErrorRaw(null);
    const on = pending.p.opts.state.chainId; // the network it was built on: the picker may have moved since
    const bt = chainById(on)?.chain.blockTime ?? 2_000;
    const w = { what: pending.what, chainId: on, since: 0, ms: 2 * bt + 5_000, settled: pending.settled ?? (() => true) };
    pending.p.opts.onStage = s => s === "sending" && setWait({ ...w, since: Date.now() });
    try {
      await finishOwners(pending.p);
      pending.after?.();
      setPending(null);
      onRefresh();
    } catch (e: any) {
      setWait(null);
      // its page has the sheet now (Shared), or it failed: the wedgie's port is closed below, so a second tap on
      // this same prepared change would sign into a closed port. Start again from the step's button.
      setPending(null);
      if (!(e instanceof Shared)) setErrorRaw({ what: pending.what, msg: friendly(e) });
    } finally {
      await pending.close?.();
      setBusy(null);
    }
  }

  const signLabel = (p: Prepared) => signerLabel(account, p.opts.state, p.opts.signers);

  /** An owners change (`calls` from the fresh chain state), confirmed with Sign like every other step. */
  const ownersChange = (what: string, label: ReactNode, build: (s: ChainState) => Promise<Call[]> | Call[], settled: (s: ChainState) => boolean, after?: () => void) =>
    prep(what, async () => {
      const st = await fresh();
      const calls = await build(st);
      const signers = ownerSigners(st, account);
      const w = await wedgieFor(st, signers);
      try {
        const p = await prepareOwners({ account, state: st, calls, signers, feeToken, setup: true, wedgie: w, label: typeof label === "string" ? label : "Change the signers" });
        return { label, p, settled, after, close: async () => w?.close() };
      } catch (e) {
        await w?.close();
        throw e;
      }
    });
  const safeCall = (functionName: "addOwnerWithThreshold" | "removeOwner" | "changeThreshold", args: readonly unknown[]) =>
    selfCall(account.address, encodeFunctionData({ abi: abi.safe, functionName, args } as any));
  const same = (x: Address, y: Address) => x.toLowerCase() === y.toLowerCase();

  // invites (components/safe/Join.tsx): a link a friend opens to send their passkey's public key; once it's back,
  // Add makes it a signer here (its signer contract is deployed in the same batch). Kept till dismissed, so the
  // same person can be added on each network.
  const IKEY = `iws.invites.${account.address.toLowerCase()}`;
  type Inv = { id: string; at: number; answer?: { x: Hex; y: Hex; name?: string } };
  const [invites, setInvites] = useState<Inv[]>([]);
  const saveInvites = (l: Inv[]) => {
    setInvites(l);
    try {
      localStorage.setItem(IKEY, JSON.stringify(l.map(({ id, at }) => ({ id, at }))));
    } catch {}
  };
  useEffect(() => {
    let l: Inv[] = [];
    try {
      l = JSON.parse(localStorage.getItem(IKEY) || "[]");
    } catch {}
    setInvites(l);
  }, [IKEY]);
  const waiting = invites.filter(i => !i.answer).map(i => i.id).join();
  useEffect(() => {
    if (!waiting) return;
    const look = async () => {
      const got = await Promise.all(
        invites.map(async i => (i.answer ? i : { ...i, answer: (await fetch(`/api/safe/invite?id=${i.id}`).then(r => r.json()).catch(() => null))?.answer })),
      );
      if (got.some((g, k) => g.answer && !invites[k].answer))
        setInvites(cur => cur.map(i => (i.answer ? i : { ...i, answer: got.find(g => g.id === i.id)?.answer })));
    };
    look();
    const t = setInterval(look, 5_000);
    return () => clearInterval(t);
  }, [waiting]); // eslint-disable-line react-hooks/exhaustive-deps

  // makes the invite and copies its link in the one tap (it only made the row; the link had to be copied after)
  async function invite() {
    setErrorRaw(null);
    const made = (async () => {
      const r = await fetch("/api/safe/invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ safe: account.address, from: loadWalletName(account.address) ?? undefined }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `invite: ${r.status}`);
      saveInvites([...invites, { id: j.id, at: Date.now() }]);
      return `${location.origin}/join#${j.id}`;
    })();
    // Safari only lets a copy through while the tap is fresh: it gets the link as a promise, before the server answers
    let copied = false;
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": made.then(l => new Blob([l], { type: "text/plain" })) })]);
        copied = true;
      }
    } catch {}
    try {
      const link = await made;
      if (!copied) copied = await copy(link);
      toast(copied ? "Invite link copied. Send it to them." : "Invite made. Tap Copy link.");
    } catch (e: any) {
      setErrorRaw({ what: "invite", msg: friendly(e) });
    }
  }
  const dismiss = (id: string) => {
    fetch(`/api/safe/invite?id=${id}`, { method: "DELETE" }).catch(() => {});
    saveInvites(invites.filter(i => i.id !== id));
  };
  // the edit is a draft: tap × to drop a signer, add any number, pick how many must sign; Save sends it all as
  // one transaction (Austin 10-28: remove someone and set the threshold together)
  type Add = { a: Address; key?: { x: Hex; y: Hex }; name?: string; v?: bigint; wedgie?: boolean }; // v: the verifiers its signer contract was made with; wedgie: a wedgie copied from another network
  const known = (o: string) => loadSigners(account.address)[o.toLowerCase()] as SignerInfo | undefined; // a signer this browser added by invite
  const [drop, setDrop] = useState<string[]>([]); // lowercase
  const [adds, setAdds] = useState<Add[]>([]);
  const [telling, setTelling] = useState<string | null>(null); // the invite whose Add is waiting on Face ID
  const [need, setNeed] = useState<number | null>(null);
  const [inKey, setInKey] = useState(0); // remounts the address box after an add
  const resetDraft = () => {
    setDrop([]);
    setAdds([]);
    setNeed(null);
    setSignerIn(null);
    setInKey(k => k + 1);
  };
  useEffect(resetDraft, [chainId, keysEdit]); // eslint-disable-line react-hooks/exhaustive-deps
  const count = st ? st.owners.length - drop.length + adds.length : 0;
  const t = st ? Math.max(1, Math.min(need ?? st.threshold, count)) : 1;
  const changed = !!st && (drop.length > 0 || adds.length > 0 || t !== st.threshold);
  const stage = (x: Add) => {
    if (!st) return;
    if (st.owners.some(o => same(o, x.a)) || adds.some(y => same(y.a, x.a))) return setErrorRaw({ what: "stage", msg: "Already a signer." });
    if (same(x.a, account.address)) return setErrorRaw({ what: "stage", msg: "That's this wallet itself." });
    setErrorRaw(null);
    setAdds([...adds, x]);
    setSignerIn(null);
    setInKey(k => k + 1);
  };
  // copy another group of networks' signers into the draft (Austin 11-16): drop who isn't there, add who is, the same
  // "M of N". Nothing is signed: Save does that, as for any edit. A passkey signer (an invited person, a wedgie) gets
  // its contract made here from the key in its code on that network.
  const groups = st ? signerGroups(states, assets).filter(g => !g.some(s => s.chainId === chainId) && signersKey(g[0]) !== signersKey(st)) : [];
  const copyFrom = async (o: ChainState) => {
    if (!st) return;
    setErrorRaw(null);
    try {
      const plus: Add[] = await Promise.all(
        o.owners.filter(x => !st.owners.some(y => same(x, y))).map(async a => {
          const code = await publicClient(o.chainId).getCode({ address: a });
          const key = keyFromCode(code);
          const v = key && [VERIFIERS, VERIFIERS_SLOT2].find(v => same(signerAddress(key.x, key.y, v), a));
          const k = known(a);
          return key && v !== undefined ? { a, key, v, name: k?.name, wedgie: o.wedgieSlots.some(w => same(w, a)) } : { a, name: k?.name };
        }),
      );
      setDrop(st.owners.filter(x => !o.owners.some(y => same(x, y))).map(x => x.toLowerCase()));
      setAdds(plus);
      setNeed(o.threshold);
    } catch (e) {
      setErrorRaw({ what: "stage", msg: friendly(e) });
    }
  };
  const toggleDrop = (o: Address) => setDrop(d => (d.includes(o.toLowerCase()) ? d.filter(x => x !== o.toLowerCase()) : [...d, o.toLowerCase()]));

  const save = () => {
    const gone = drop.slice();
    const plus = adds.slice();
    const goal = t;
    const faceIdGoes = gone.includes(account.burnerSigner.toLowerCase());
    ownersChange(
      "save",
      <span className="stack" style={{ gap: 4 }}>
        {gone.map(o => (
          <span key={o}>
            Remove {known(o)?.wallet ? <Addr a={known(o)!.wallet!} signer={o as Address} chainId={chainId} inline /> : <Addr a={shownAs(o as Address, st!)} chainId={chainId} inline />}
            {same(o as Address, account.burnerSigner) ? ` (this device's ${bio()})` : ""}
          </span>
        ))}
        {plus.map(x => (
          <span key={x.a}>
            Add {x.key && x.wedgie ? <Addr a={wedgieHome(x.key)} chainId={chainId} plain inline /> : x.key ? <Addr a={passkeyHome(x.key)} signer={x.a} chainId={chainId} inline /> : <Addr a={x.a} chainId={chainId} inline />} {x.name ?? ""}
          </span>
        ))}
        <span>
          Needs {goal} of {st!.owners.length - gone.length + plus.length}
        </span>
      </span>,
      async st => {
        const calls: Call[] = [];
        let owners = [...st.owners];
        let thr = st.threshold;
        for (const x of plus) {
          if (owners.some(o => same(o, x.a))) throw new Error(`${x.a} is already a signer.`);
          if (x.key) calls.push(deploySignerCall(x.key.x, x.key.y, x.v ?? VERIFIERS));
          calls.push(safeCall("addOwnerWithThreshold", [x.a, BigInt(thr)]));
          owners = [x.a, ...owners]; // the Safe puts a new owner first
        }
        for (const o of gone) {
          const i = owners.findIndex(x => same(x, o as Address));
          if (i < 0) throw new Error(`${o} isn't a signer any more.`);
          if (owners.length < 2) throw new Error("A wallet needs at least one signer.");
          // getOwners is the Safe's linked list in order: the one before it, or the sentinel for the first
          const prev = i === 0 ? "0x0000000000000000000000000000000000000001" : owners[i - 1];
          thr = Math.min(thr, owners.length - 1);
          calls.push(safeCall("removeOwner", [prev, owners[i], BigInt(thr)]));
          owners.splice(i, 1);
        }
        if (goal !== thr) {
          // going past 1 of N: Face ID gets its daily limit in the same batch (it can't send alone any more)
          if (st.threshold <= 1 && goal > 1 && !faceIdGoes && st.owners.some(o => same(o, account.burnerSigner))) calls.unshift(...(await budgetFirst(st)));
          calls.push(safeCall("changeThreshold", [BigInt(goal)]));
        }
        return calls;
      },
      s => s.threshold === goal && gone.every(o => !s.owners.some(x => same(x, o as Address))) && plus.every(x => s.owners.some(o => same(o, x.a))),
      () => {
        plus.filter(x => x.key && !x.wedgie).forEach(x => saveSigner(account.address, x.a, { name: x.name, passkey: true, wallet: passkeyHome(x.key!) }));
        resetDraft();
      },
    );
  };

  // a wallet that paired its wedgie before the 60-day layout: the same move on its own (the wedgie signs it too)
  const upgradeLayout = () =>
    prep("layout", async () => {
      const st = await fresh();
      const calls = await toLayout(st);
      if (!calls.length) throw new Error("Already done.");
      const signers = ownerSigners(st, account);
      const w = await wedgieFor(st, signers);
      try {
        const p = await prepareOwners({ account, state: st, calls, signers, feeToken, setup: true, wedgie: w, label: "Recovery: DAO 60 days" });
        return { label: "The DAO waits 60 days", p, settled: s => s.modules.includes(RECOVERY_60D), close: async () => w?.close() };
      } catch (e) {
        await w?.close();
        throw e;
      }
    });

  // your own guardians: on the 14-day module (the DAO is on 60, or 7). Austin 10-30: set them up here and on wedgie.dev.
  // Never while a recovery runs: a guardian change drops it.
  const setGuardians = (next: Address[], label: string) =>
    prep("guardian", async () => {
      const s = await fresh();
      if (s.recovery) throw new Error("A recovery is running. Cancel it or let it finish first.");
      if (!s.stored) throw new Error("Couldn't read the recovery addresses.");
      const code = await publicClient(chainId).getCode({ address: RECOVERY_14D }).catch(() => undefined);
      if (!code || code === "0x") throw new Error(`Your own recovery addresses aren't on ${chainById(chainId)?.name} yet.`);
      const calls: Call[] = [];
      if (!s.modules.some(m => same(m, RECOVERY_14D))) calls.push(selfCall(account.address, encodeFunctionData({ abi: abi.safe, functionName: "enableModule", args: [RECOVERY_14D] })));
      calls.push(...guardianListCalls(RECOVERY_14D, s.stored[RECOVERY_14D] ?? [], next));
      if (!calls.length) throw new Error("Already done.");
      const signers = ownerSigners(s, account);
      const w = await wedgieFor(s, signers);
      try {
        const p = await prepareOwners({ account, state: s, calls, signers, feeToken, setup: true, wedgie: w, label });
        const want = next.map(g => g.toLowerCase()).sort().join();
        return {
          label,
          p,
          settled: x => (x.stored?.[RECOVERY_14D] ?? []).map(g => g.toLowerCase()).sort().join() === want,
          after: () => (recoveryChecked(account.address), setGuardKey(k => k + 1)), // just set: the next check is 90 days on
          close: async () => w?.close(),
        };
      } catch (e) {
        await w?.close();
        throw e;
      }
    });

  const addWedgie = () =>
    prep("wedgie", async () => {
      if (!st) throw new Error("Still loading");
      const w = await Wedgie.connect(); // first, while it's still the tap (the port prompt needs one)
      try {
        const st = await fresh();
        if (st.hasWedgie) throw new Error("The wedgie is already on this wallet here.");
        const { key, pq } = await w.keys();
        if (pq) {
          // a post-quantum wedgie (PQ Safe Signer): its owner needs both of its keys, and is the address on its own
          // screen. One more signer and nothing else: no daily limit comes with it (the passkey alone would spend past
          // both keys), and recovery stays as it is. The relay puts its contracts out in the same transaction
          if (!pqSite) throw new Error("Your wedgie is in PQ Safe Signer. This wallet needs Safe Signer.");
          const owner = pqWedgieOwner(pq);
          const need = Math.min(Math.max(wedgieNeed ?? st.threshold, 1), st.owners.length + 1);
          const p = await prepareOwners({ account, state: st, calls: [safeCall("addOwnerWithThreshold", [owner, BigInt(need)])], signers: ownerSigners(st, account), feeToken, setup: true, wedgie: w, pqWedgie: pq });
          const note = (
            <>
              Its address is <Who address={owner} chain={st.chainId} size={18} inline />. It must match the wedgie&apos;s screen. If it doesn&apos;t, cancel.
            </>
          );
          return { label: "Add your post-quantum wedgie as a signer", note, p, after: () => onAccount({ ...account, pqWedgie: pq }), settled: s => s.owners.some(o => same(o, owner)), close: () => w.close() };
        }
        const [w1] = wedgieSigners(key);
        // one more signer; how many are needed after is your pick (Austin 11-06: start at 1 of 2, 2 of 2 is an option).
        // Face ID's daily limit and the DAO's 60 days come in the same batch either way (first: see recoveryLayoutCalls)
        const need = Math.min(Math.max(wedgieNeed ?? st.threshold, 1), st.owners.length + 1);
        const calls = [
          ...(await toLayout(st)),
          ...(await budgetFirst(st)),
          deploySignerCall(key.x, key.y, VERIFIERS),
          safeCall("addOwnerWithThreshold", [w1, BigInt(need)]),
        ];
        const p = await prepareOwners({ account, state: st, calls, signers: ownerSigners(st, account), feeToken, setup: true, wedgie: w });
        // its key comes from whatever answered on USB (or the drive): show the address that key makes, to hold against the
        // wedgie's own screen, before anything is signed (audit 11-13: a fake device's key would spend alone at 1 of 2)
        const note = (
          <>
            Its address is <Who address={wedgieHome(key)} chain={st.chainId} size={18} inline />. It must match the wedgie&apos;s screen. If it doesn&apos;t, cancel.
            <span className="fine"> Below, its signer on this wallet shows as <Who address={w1} chain={st.chainId} size={16} inline />.</span>
          </>
        );
        return { label: "Add your wedgie as a signer", note, p, after: () => onAccount({ ...account, wedgie: key }), settled: s => s.hasWedgie, close: () => w.close() };
      } catch (e) {
        await w.close();
        throw e;
      }
    });

  // what === the step's own action: its button, or the confirm that replaces it, plus that step's error
  const action = (what: string, button: ReactNode) => (
    <>
      {wait?.what === what && wait.chainId === chainId ? (
        <div className="stack" style={{ gap: 8 }}>
          <p className="fine">{busy ? "Executing…" : <>Waiting for <Net chainId={chainId} />…</>}</p>
          <TimedBar ms={wait.ms} />
        </div>
      ) : pending?.what === what ? (
        <div className="stack" style={{ gap: 8 }} ref={confirmRef}>
          <b>{pending.label}</b>
          {pending.note && <p>{pending.note}</p>}
          <div className="recess stack" style={{ gap: 6, overflowWrap: "anywhere", minWidth: 0 }}>
            <WhatItDoes chainId={pending.p.opts.state.chainId} safe={account.address} calls={callsOf(pending.p.t)} signs={pending.p.t} />
          </div>
          {/* the same Fee and Signed by rows as Send and Swap */}
          <div className="card">
            <div className="line">
              <span>Fee</span>
              <span>{feeText(pending.p.fee, pending.p.opts.feeToken, nativeSymbol(pending.p.opts.state.chainId))}</span>
            </div>
            <div className="line">
              <span>Signed by</span>
              <span><Words text={signLabel(pending.p)} /></span>
            </div>
          </div>
          <button className="btn btn-green wide" onClick={sign} disabled={!!busy}>
            {busy ? stageLabel("signing") : "Sign"}
          </button>
          <button
            className="btn wide"
            disabled={!!busy}
            onClick={async () => {
              await pending.close?.();
              setPending(null);
            }}
          >
            Cancel
          </button>
        </div>
      ) : (
        button
      )}
      {error?.what === what && <ErrorLine text={error.msg} />}
    </>
  );

  const layout = !!st?.modules.includes(RECOVERY_60D);
  const mine = (st?.stored?.[RECOVERY_14D] ?? []).filter(g => !same(g, DAO)); // your own guardians (14 days)
  const daoWait = st ? daoDays(st) : null;
  const idle = !!busy || !!pending || !!wait || !canPay;
  // A wallet opened by its address (Austin 11-23): only what that Safe has. No daily limit, no recovery, no recovery
  // alerts, no invites unless they are on it; nothing to edit until this browser holds one of its signers.
  const ours = !account.watch;
  const can = canSign(account, states);
  const hasRecovery = !!st?.recoveries.some(r => r.guardians?.length);
  // why a step's button is grey, said under it (a green button that does nothing is a bug report)
  const blocked = busy ? null
    : !canPay ? <>Needs gas on <Net chainId={chainId} /> first.</>
    : pending ? "Finish or cancel the change above first."
    : wait ? <>Waiting for the last change on <Net chainId={wait.chainId} />…</>
    : null;



  return (
    <div className="stack">
      <h2>{ours ? "Instant Wallet is a Safe multisig" : "Safe multisig"}</h2>
      <ChainSelect value={chainId} onChange={setChainId} />
      {/* Post-quantum, the first card, right under the network (Austin 12-10: "move it to the top", "right under the
          pulldown"): the staging site only (lib/pq.ts), one card per network where the upgrade is offered, whichever
          network is picked. The light is off again when a newer
          check is out (the gear on Home has a red mark then) */}
      {pqSite && ours && UPGRADE_CHAINS.map(c => {
        const s = states.find(x => x.chainId === c);
        return (
          <Step title={<>Post-quantum on <Net chainId={c} /></>} done={upgraded(s) && !outdated(s) && !partly(s)} warn={upgraded(s) && !outdated(s) && partly(s)} key={`pq${c}`}>
            <PQUpgrade account={account0} st={s} assets={assets} onRefresh={onRefresh} onPoll={onPoll} toast={toast} />
          </Step>
        );
      })}
      {st && (
        <Summary
          key={chainId}
          account={account}
          st={st}
          assets={assets}
          onRefresh={onRefresh}
          onPoll={onPoll}
          toast={toast}
          copy={
            keysEdit &&
            groups.map(g => (
              <button key={g[0].chainId} className="pill row copy-group" style={{ gap: 6 }} onClick={() => copyFrom(g[0])} disabled={idle} aria-label={`Copy the signers of ${g.map(s => chainById(s.chainId)?.name).join(", ") /* plain text: a label */}`}>
                <span className="net-stack">
                  {g.map(s => (
                    <ChainIcon key={s.chainId} chainId={s.chainId} size={18} />
                  ))}
                </span>
                {g[0].threshold} of {g[0].owners.length}
                <CopyIcon size={14} />
              </button>
            ))
          }
        >
          {/* every owner, so the rows match "N of M" (an older wallet's wedgie is in 2 slots: 2 rows) */}
          {st.owners.map(o => {
            const gone = drop.includes(o.toLowerCase());
            return (
              <div className="keyrow" key={o} style={{ padding: 0, opacity: gone ? 0.45 : 1 }}>
                <span className="row" style={{ gap: 8, textDecoration: gone ? "line-through" : undefined }}>
                  {/* a wedgie by the address on its own home screen */}
                  {howSigns(account, st, o) === "faceid" ? (
                    <BioSigner />
                  ) : known(o)?.wallet ? (
                    // someone else's passkey: their Instant Wallet, the signer contract on its corner
                    <Addr a={known(o)!.wallet!} signer={o} name={known(o)!.name} chainId={chainId} />
                  ) : (
                    <Addr a={howSigns(account, st, o) === "wedgie" ? shownAs(o, st) : o} chainId={chainId} plain={howSigns(account, st, o) === "wedgie"} />
                  )}
                                    {howSigns(account, st, o) === "wedgie" && (
                    <button className="pill row" style={{ gap: 4 }} onClick={() => (setWedgieOpen(v => !v), setWedgieLook(null))} aria-expanded={wedgieOpen}>
                      <WedgieIcon size={26} />
                      {!wedgieOpen ? (
                        "wedgie"
                      ) : !wedgieLook || wedgieLook.looking ? (
                        "finding…"
                      ) : (
                        <>
                          <span className={`dot ${wedgieLook.tone}`} /> {wedgieLook.tone === "ok" ? "connected" : "wedgie"}
                        </>
                      )}
                    </button>
                  )}
                </span>
                {keysEdit &&
                  (gone ? (
                    <button className="pill" onClick={() => toggleDrop(o)} disabled={idle} aria-label="Keep this signer">
                      Undo
                    </button>
                  ) : (
                    <RemoveX onClick={() => toggleDrop(o)} disabled={idle || count < 2} label="Remove this signer" />
                  ))}
              </div>
            );
          })}
          {adds.map(x => (
            <div className="keyrow" key={x.a} style={{ padding: 0 }}>
              <span className="row" style={{ gap: 8 }}>
                {x.key && x.wedgie ? <Addr a={wedgieHome(x.key)} chainId={chainId} plain /> : x.key ? <Addr a={passkeyHome(x.key)} signer={x.a} name={x.name} chainId={chainId} /> : <Addr a={x.a} chainId={chainId} />}
                <span className="fine">new</span>
              </span>
              <RemoveX onClick={() => setAdds(adds.filter(y => y !== x))} disabled={idle} label="Don't add" />
            </div>
          ))}
          {wedgieOpen && st.hasWedgie && <WedgiePanel account={account} states={states} onStatus={setWedgieLook} />}
          {!can ? null : !keysEdit ? (
            <button className="btn btn-sm" onClick={() => setKeysEdit(true)}>
              Edit signers
            </button>
          ) : (
            <>
              <AddressInput
                key={`${chainId}-${inKey}`}
                onChange={setSignerIn}
                placeholder="Add: 0x… or name.eth"
                inside={
                  !st.hasWedgie && (
                    <button type="button" className="pill" onClick={() => setWedgieAdd(true)} aria-label="Add a wedgie">
                      <WedgieIcon size={22} />
                    </button>
                  )
                }
                after={
                  <button className="btn btn-sm" onClick={() => signerIn && stage({ a: signerIn })} disabled={idle || !signerIn}>
                    Add
                  </button>
                }
              />
              {error?.what === "stage" && <ErrorLine text={error.msg} />}
              {invites.map(i => {
                const who = i.answer && rememberHome(i.answer); // from here on <Who> draws this signer as their wallet, the signing sheet too
                if (who && (st.owners.some(o => same(o, who)) || adds.some(x => same(x.a, who)))) return null;
                return (
                  <div key={i.id} className="keyrow" style={{ padding: 0, justifyContent: "flex-start", gap: 8 }}>
                    <RemoveX onClick={() => dismiss(i.id)} label="Remove this invite" />
                    {who ? (
                      <span className="stack" style={{ gap: 6 }}>
                      {/* anyone who sees the link first can answer it, with any name: compare with them (audit 11-13, WEB-7) */}
                      <span className="fine">Ask them: same picture, ends {passkeyHome(i.answer!).slice(-4)}?</span>
                      <span className="row" style={{ gap: 8 }}>
                        <Addr a={passkeyHome(i.answer!)} signer={who} name={i.answer!.name} chainId={chainId} />
                        {/* one Face ID first: it tells this wallet's other devices they are a person, not a wedgie */}
                        <button
                          className="pill"
                          disabled={idle || telling === i.id}
                          onClick={async () => {
                            setTelling(i.id);
                            setErrorRaw(null);
                            try {
                              await publishFriend(account, i.answer!, i.answer!.name);
                              stage({ a: who, key: { x: i.answer!.x, y: i.answer!.y }, name: i.answer!.name });
                            } catch (e) {
                              setErrorRaw({ what: "stage", msg: friendly(e) });
                            } finally {
                              setTelling(null);
                            }
                          }}
                        >
                          {telling === i.id ? stageLabel("signing") : "It matches: Add"}
                        </button>
                      </span>
                      </span>
                    ) : (
                      <>
                        <span className="fine grow">Waiting for them…</span>
                        <CopyLink link={`${location.origin}/join#${i.id}`} message="Invite link copied. Send it to them." label="Copy link" />
                      </>
                    )}
                  </div>
                );
              })}
              {/* an invite is answered with a passkey and told to this wallet's devices with Face ID: an Instant Wallet's own */}
              {ours && (
                <p className="fine">
                  No address?{" "}
                  <a href="#" onClick={e => (e.preventDefault(), invite())}>
                    Copy an invite link
                  </a>
                  .
                </p>
              )}
              {error?.what === "invite" && <ErrorLine text={error.msg} />}
              {count > 1 && (
                <div className="row" style={{ gap: 8 }}>
                  <span>Needs</span>
                  <button className="pill" onClick={() => setNeed(t - 1)} disabled={idle || t <= 1} aria-label="Fewer">
                    −
                  </button>
                  <b>
                    {t} of {count}
                  </b>
                  <button className="pill" onClick={() => setNeed(t + 1)} disabled={idle || t >= count} aria-label="More">
                    +
                  </button>
                </div>
              )}
              {wedgieAdd && !st.hasWedgie && (
                <Sheet onClose={() => !busy && setWedgieAdd(false)}>
                  <div className="stack">
                    <div className="keyrow" style={{ padding: 0 }}>
                      <h2 className="row" style={{ gap: 8 }}>
                        <WedgieIcon size={34} /> Add a wedgie
                      </h2>
                      <button className="btn btn-sm" onClick={() => setWedgieAdd(false)} disabled={!!busy}>Close</button>
                    </div>
                    <WedgiePanel
                      account={account}
                      states={states}
                      add={action(
                        "wedgie",
                        <>
                          {(() => {
                            const of = st.owners.length + 1;
                            const n = Math.min(wedgieNeed ?? st.threshold, of);
                            return (
                              <div className="row" style={{ gap: 8 }}>
                                <span>Needs</span>
                                <button className="pill" onClick={() => setWedgieNeed(n - 1)} disabled={idle || n <= 1} aria-label="Fewer">
                                  −
                                </button>
                                <b>
                                  {n} of {of}
                                </b>
                                <button className="pill" onClick={() => setWedgieNeed(n + 1)} disabled={idle || n >= of} aria-label="More">
                                  +
                                </button>
                                <span className="fine">{n === 1 ? "any one signs" : n === of ? "all of them sign" : ""}</span>
                              </div>
                            );
                          })()}
                          <button className="btn btn-green wide" onClick={addWedgie} disabled={idle}>
                            {busy === "wedgie" ? "Check the wedgie…" : "Add it as a signer"}
                          </button>
                          {blocked && <p className="fine">{blocked}</p>}
                          {!canPay && assets.some(a => a.chainId !== chainId && (a.usd ?? 0) >= 0.5) && (
                            <button className="btn wide" onClick={() => onFund(chainId)}>
                              Add gas on <Net chainId={chainId} />
                            </button>
                          )}
                        </>,
                      )}
                    />
                  </div>
                </Sheet>
              )}
              {action(
                "save",
                changed && (
                  <button className="btn btn-green wide" onClick={save} disabled={idle}>
                    {busy === "save" ? stageLabel("quote") : "Save"}
                  </button>
                ),
              )}
              {!pending && !wait && (
                <button className="btn wide" onClick={() => setKeysEdit(false)} disabled={!!busy}>
                  {changed ? "Cancel" : "Done"}
                </button>
              )}
            </>
          )}
        </Summary>
      )}

      {!st && <p className="fine">Loading…</p>}
      {!can ? null : !canPay ? (
        <div className="card stack" style={{ gap: 8 }}>
          <p className="fine">No gas on <Net chainId={chainId} /> for changes.</p>
          {assets.some(a => a.chainId !== chainId && (a.usd ?? 0) >= 0.5) ? (
            <button className="btn btn-green wide" onClick={() => onFund(chainId)}>
              Add gas on <Net chainId={chainId} />
            </button>
          ) : (
            <p className="fine">Add USDC or {nativeSymbol(chainId)} on <Net chainId={chainId} /> first.</p>
          )}
        </div>
      ) : (
        st && !st.deployed && ours && <p className="fine">The first change on <Net chainId={chainId} /> also sets up the wallet there.</p>
      )}



      {(ours || hasRecovery) && <div className="card stack" style={{ gap: 10 }}>
        {st?.recoveries
          .filter(r => r.guardians?.length)
          .map(r => (
            <div className="keyrow" key={r.module} style={{ padding: 0 }}>
              <b>{r.days}-day recovery</b>
              <span className="row" style={{ gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                {r.guardians!.map(g => (
                  <Addr key={g} a={g} chainId={chainId} name={g.toLowerCase() === DAO.toLowerCase() ? "dao.buidlguidl.eth" : undefined} />
                ))}
              </span>
            </div>
          ))}
        {!can ? null : !recEdit ? (
          <button className="btn btn-sm" onClick={() => setRecEdit(true)}>
            Edit / learn more
          </button>
        ) : (
          <>
            <p className="fine">
              Lose your signers? The DAO (dao.buidlguidl.eth) can replace them after {daoWait ?? 7} days. You can cancel before then.
            </p>
            <p className="fine">
              Any one of your recovery addresses can too, after 14 days.
            </p>
            {mine.map(g => (
              <div className="keyrow" key={g} style={{ padding: 0 }}>
                <Who address={g} chain={chainId} />
                <RemoveX disabled={idle} label="Remove this recovery address" onClick={() => setGuardians(mine.filter(x => !same(x, g)), "Remove recovery address")} />
              </div>
            ))}
            {action(
              "guardian",
              <AddressInput
                key={`${chainId}-${guardKey}`}
                onChange={setGuardIn}
                placeholder="Add a recovery address: 0x… or name.eth"
                after={
                  <button
                    className="btn btn-sm"
                    onClick={() => guardIn && setGuardians([...mine.filter(x => !same(x, guardIn)), guardIn], "Add recovery address")}
                    disabled={idle || !guardIn || mine.some(x => same(x, guardIn)) || same(guardIn, DAO)}
                  >
                    {busy === "guardian" ? stageLabel("quote") : "Add"}
                  </button>
                }
              />,
            )}
            {st &&
              st.has60 &&
              !layout &&
              action(
                "layout",
                <button className="btn wide" onClick={upgradeLayout} disabled={idle}>
                  {busy === "layout" ? stageLabel("quote") : "Make the DAO wait 60 days"}
                </button>,
              )}
            <button className="btn wide" onClick={() => setRecEdit(false)} disabled={!!busy}>
              Done
            </button>
          </>
        )}
      </div>}

      {/* signed up for with this wallet's own passkey */}
      {features.alerts && ours && (
        <Step title="Recovery alerts" key="alerts">
          <Alerts account={account} toast={toast} />
        </Step>
      )}

      <Step title={<>Your node on <Net chainId={chainId} /></>} key={`rpc${chainId}`}>
        <RpcSetting chainId={chainId} toast={toast} />
      </Step>

      {local && (
        <Step title="No external traffic" key="noext">
          <NoExternal toast={toast} />
        </Step>
      )}

      {local && (
        <Step title="Balances and prices" key="indexer">
          <LocalIndexer chainId={chainId} toast={toast} />
        </Step>
      )}

      <Step title="Simulator" key="sim">
        <SimSetting toast={toast} />
      </Step>

      <Step title="Mode" key="mode">
        <ModeSetting />
      </Step>

      {/* the address behind this device's passkey: the signer rows show only Touch ID / Face ID */}
      {hasPasskey(account) && <div className="card stack" style={{ gap: 8 }}>
        <span className="row" style={{ gap: 8 }}>
          <BioIcon />
          <b>{bio()} signs as</b>
        </span>
        <div className="keyrow" style={{ padding: 0 }}>
          <Addr a={account.burnerSigner} chainId={chainId} plain />
          <CopyAddress address={account.burnerSigner} label={null} />
        </div>
      </div>}


      <OldBurner toast={toast} />

      {ours && <button className="btn btn-green wide" onClick={() => onShare(chainId)}>
        Share crypto on <Net chainId={chainId} />
      </button>}

      <LocalRelay />
      <LocalOff />

      {!inApp() && (
        <a className={`btn ${ours ? "btn-dark " : ""}wide`} href="/install">
          Install the app or extension
        </a>
      )}

      {/* the whole wallet on your own computer, if this site is ever gone: README "Run it fully local" */}
      <a
        className="btn wide"
        href="https://github.com/clawdbotatg/instant-wallet#run-it-fully-local-if-instantwalletio-is-gone"
        target="_blank"
        rel="noopener noreferrer"
      >
        Fork and run locally ↗
      </a>
    </div>
  );
}

/**
 * xdai.io: the old Burner Wallet. Copy out a key this browser has (lib/brand.ts), or load one from somewhere else, as
 * a private key or as the old "seed phrase" box's text (any text: lib/brand.ts brainKey). Loading opens the move screen.
 */
function OldBurner({ toast }: { toast: (m: string) => void }) {
  const [key, setKey] = useState<Hex | null>(null);
  const [xdai, setXdai] = useState(false);
  const [pk, setPk] = useState("");
  const [phrase, setPhrase] = useState("");
  useEffect(() => {
    // only on xdai.io, only after an old Burner was moved into this wallet
    setKey(isXdai() ? oldBurnerKey() : null);
    setXdai(isXdai());
  }, []);
  const load = (k: Hex | null) => {
    if (!k) return toast("That's not a private key");
    window.location.href = `/pk#${k}`; // the claim screen: what's on it, then move it into this wallet
  };
  const field = { autoComplete: "off", autoCorrect: "off", autoCapitalize: "none", spellCheck: false } as const;
  return (
    <>
      {key && (
        <button className="btn wide" onClick={async () => toast((await copy(key)) ? "Old Burner private key copied" : "Couldn't copy")}>
          Copy old Burner private key
        </button>
      )}
      {xdai && (
        <div className="card stack" style={{ gap: 10 }}>
          <b>Load old Burner Wallet</b>
          <div className="row">
            <div className="input grow">
              <input {...field} placeholder="private key" value={pk} onChange={e => setPk(e.target.value)} />
            </div>
            <button className="btn btn-green btn-sm" disabled={!pk.trim()} onClick={() => load(claimKey(pk.trim(), true))}>
              Load
            </button>
          </div>
          <div className="row">
            <div className="input grow">
              <input {...field} type="password" placeholder="seed phrase" value={phrase} onChange={e => setPhrase(e.target.value)} />
            </div>
            <button className="btn btn-green btn-sm" disabled={!phrase} onClick={() => load(brainKey(phrase))}>
              Load
            </button>
          </div>
          <p className="fine">Type it exactly as in the old Burner Wallet, spaces and capitals too.</p>
        </div>
      )}
    </>
  );
}


/** This chain's Safe: the daily limit (Face ID alone), M of N for anything else, then the signers (`children`). */
function Summary({ account, st, assets, onRefresh, onPoll, toast, copy, children }: { account: SafeAccount; st: ChainState; assets: Asset[]; onRefresh: () => void; onPoll: () => void; toast: (m: string) => void; copy?: ReactNode; children: ReactNode }) {
  const [edit, setEdit] = useState(false);
  const close = useCallback(() => setEdit(false), []); // stable: the editor's wait effect depends on it
  const coin = nativeSymbol(st.chainId);
  const b = st.threshold > 1 ? st.budget : null;
  const coinUsd = assets.find(a => a.chainId === st.chainId && a.asset === ETH)?.price ?? null;
  return (
    <div className="card stack" style={{ gap: 10 }}>
      {b && (
        <p className="row" style={{ gap: 8 }}>
          <span>
            Daily limit: <b>{amount(formatUnits(b.usdcMax, 6))} USDC + {amount(formatUnits(b.ethMax, 18))} {coin}</b>
            {coinUsd ? <span className="fine"> ({usd(Number(formatUnits(b.ethMax, 18)) * coinUsd)} in {coin})</span> : null}
          </span>
          {!edit && (
            <button aria-label="Change the daily limit" onClick={() => setEdit(true)} style={{ border: 0, padding: 4, background: "none", color: "var(--muted)", cursor: "pointer", display: "flex" }}>
              <PencilIcon size={16} />
            </button>
          )}
        </p>
      )}
      {b && edit && <ChainLimit account={account} st={st} assets={assets} onRefresh={onRefresh} onPoll={onPoll} toast={toast} onClose={close} />}
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <p>
          {b ? "Anything else" : "Signers"}:{" "}
          <b>
            {st.threshold} of {st.owners.length}
          </b>
        </p>
        {copy}
      </div>
      {children}
    </div>
  );
}

function Step({ title, done, warn, children }: { title: React.ReactNode; done?: boolean; warn?: boolean; children: React.ReactNode }) {
  return (
    <div className={`card step ${done ? "done" : ""}`}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <b>{title}</b>
        <span className={`led ${done ? "on" : warn ? "warn" : ""}`} />
      </div>
      {children}
    </div>
  );
}

/** An address: blockie + short link (or its name) to the explorer (no chain chip: the chain is already picked above). inline: in a sentence */
function Addr({ a, chainId, inline, name, plain, signer }: { a: Address; chainId: number; inline?: boolean; name?: string; plain?: boolean; signer?: Address }) {
  const url = explorerAddress(chainId, a);
  return <Who address={a} chain={chainId} label={name} link={url ?? undefined} plain={plain} size={inline ? 18 : 22} inline={inline} signer={signer} />;
}
