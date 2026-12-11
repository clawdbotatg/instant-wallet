"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type Address, type Hash, type Hex, encodeFunctionData, getAddress, isAddress, parseAbi, size, zeroAddress } from "viem";
import { chainById, explorerTx, publicClient } from "@/lib/chains";
import { recoverKeys, bio } from "@/lib/passkey";
import { MULTISEND_CALL_ONLY } from "@/lib/safe/config";
import { type Call, type Sig, abi, batch, execData, safeTxHash, signerAddress } from "@/lib/safe/core";
import { callsOf, relayFee } from "@/lib/safe/describe";
import { unpackMultiSend } from "@/lib/safe/fee";
import { connectHot, hotAvailable, hotHas, hotSend, hotSign } from "@/lib/safe/hot";
import { type Prepared, Shared, feeCalls, finishOwners, getQuote, ownerSigners, ownersSend, prepareOwners, usesWedgie, waitFor } from "@/lib/safe/send";
import { signForSite } from "@/lib/safe/connect";
import { type Waiting, allSignatures, checkSigs, deleteHash, dropTx, forgetLocal, fromLink, headline, openTx, readWaiting, safeAppTxLink, shareTx, sigHex, txLink } from "@/lib/safe/share";
import { passkeySign } from "@/lib/safe/sign";
import { startSending } from "@/lib/safe/sending";
import { executeWaiting, sentOut } from "@/lib/safe/execute";
import { type ChainState, keyFromCode, loadAccount, loadSigners, onChain, pqWedgieHere, readChain, wedgieHome, wedgieSigners } from "@/lib/safe/state";
import { pqWedgieOwner } from "@/lib/safe/pq/lean";
import { isPQ } from "@/lib/pq";
import { Wedgie, wedgieSupported } from "@/lib/safe/wedgie";
import { Net, BioSigner, Blockie, CopyLink, Eject, ExecutedLine, RemoveX, Who, Words, useToast, FROM_MINE, stageLabel, useOfferMine } from "../bits";
import { friendly } from "@/lib/friendly";
import { Progress, useSendProgress } from "./Progress";
import { ErrorLine } from "./WedgieButton";
import { WhatItDoes } from "./WhatItDoes";

// pq: the owners that are post-quantum wedgies' (lowercase): they sign as a wedgie, in PQ Safe Signer
type Onchain = { owners: Address[]; threshold: number; nonce: bigint; passkeys: Address[]; contracts: Address[]; version: string; homes: Record<string, Address>; pq: string[] };
const PASSKEY_SIGNER_SIZE = 236; // a passkey signer proxy (lib/safe/state.ts): a phone's Face ID or a wedgie
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const SAFE_VERSION = parseAbi(["function VERSION() view returns (string)"]);
const ERC6492 = "6492".repeat(16); // the ERC-6492 suffix: a signature that deploys first (useless to a Safe)

/**
 * /tx/<chain>/<safe>#<code>: one Safe transaction anyone can open (docs/MULTI-SIGNER.md). What it does, who signed,
 * Sign with whatever you have (Face ID, a wedgie, a browser wallet), and Send once there are enough signatures.
 * Without a code (?h=<safeTxHash>) it's found in the shared queue. Inside the wallet (a sheet) it gets `code` and
 * leaves the address bar alone.
 */
/** Tell whoever waits on this Safe tx (a site that asked for it, SafeConnect) the chain hash, the moment there is one. */
/** Back to the wallet's Home (SafeApp takes it); outside the wallet, to the home page. */
const goHome = () => {
  if (window.dispatchEvent(new CustomEvent("iw:home", { cancelable: true }))) location.assign("/");
};

export function TxPage({ chainId, safe, code: inWallet }: { chainId: number; safe: Address; code?: string }) {
  const [w, setW] = useState<Waiting | null>(null);
  const [valid, setValid] = useState<Waiting["sigs"]>([]);
  const [chain, setChain] = useState<Onchain | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const running = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Hash | null>(null);
  // the Execute bar: "sending" until the relay hands back a hash, then "confirming" until it lands
  const [stage, setStage] = useState<"sending" | "confirming" | null>(null);
  const [pending, setPending] = useState<Hash | null>(null);
  const [missing, setMissing] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [mine, setMine] = useState<ChainState | null>(null);
  const [rej, setRej] = useState<Prepared | null>(null); // this wallet's own Reject, ready to sign (as on Home's card)
  const bar = useSendProgress();
  const [ahead, setAhead] = useState<Waiting | null>(null); // the queued tx at the wallet's next number: the one blocking this one
  const [toast, setToast] = useToast();

  // the Safe from the chain, the tx from the link (or the queue), its signatures from everywhere, each checked
  const load = useCallback(async () => {
    const pc = publicClient(chainId);
    const [owners, threshold, nonce, version] = (await Promise.all([
      pc.readContract({ address: safe, abi: abi.safe, functionName: "getOwners" }),
      pc.readContract({ address: safe, abi: abi.safe, functionName: "getThreshold" }),
      pc.readContract({ address: safe, abi: abi.safe, functionName: "nonce" }),
      pc.readContract({ address: safe, abi: SAFE_VERSION, functionName: "VERSION" }).catch(() => ""),
    ])) as [Address[], bigint, bigint, string];
    const os = owners.map(o => getAddress(o));
    const codes = await Promise.all(os.map(o => pc.getCode({ address: o }).catch(() => undefined)));
    // each passkey signer's home address (what a wedgie shows on its screen), read from its contract's key
    const homes: Record<string, Address> = {};
    os.forEach((o, i) => {
      const k = keyFromCode(codes[i]);
      if (k) homes[o.toLowerCase()] = wedgieHome(k);
    });
    // an EIP-7702 account (0xef0100…: a MetaMask smart account) is a plain wallet that signs in MetaMask, not another
    // Safe (Austin 11-12: austingriffith.eth showed as "Another wallet", waiting, with no way to sign)
    const isCode = (i: number) => !!codes[i] && codes[i] !== "0x" && !codes[i]!.startsWith("0xef0100");
    // a contract that isn't a passkey's signer may be a post-quantum wedgie's owner (state.ts pqWedgieHere)
    const paired = loadAccount()?.pqWedgie;
    const pq = isPQ() ? (await Promise.all(os.map((o, i) => (isCode(i) && size(codes[i]!) !== PASSKEY_SIGNER_SIZE ? pqWedgieHere(chainId, o, paired).catch(() => undefined) : undefined)))).flatMap((k, i) => (k ? [os[i].toLowerCase()] : [])) : [];
    setChain({
      owners: os,
      threshold: Number(threshold),
      nonce,
      passkeys: os.filter((_, i) => isCode(i) && size(codes[i]!) === PASSKEY_SIGNER_SIZE),
      contracts: os.filter((o, i) => isCode(i) && size(codes[i]!) !== PASSKEY_SIGNER_SIZE && !pq.includes(o.toLowerCase())),
      version,
      homes,
      pq,
    });
    const code = inWallet ?? location.hash.slice(1);
    const linked = code ? fromLink(chainId, safe, code) : null;
    const h = (linked?.hash ?? (inWallet ? "" : new URLSearchParams(location.search).get("h")) ?? "").toLowerCase();
    // the link has the tx and its signatures: on screen now, the queue (Safe's service can take seconds) adds to it after
    if (linked) {
      const ok = await checkSigs(linked).catch(() => []);
      setW({ ...linked });
      setValid(ok);
    }
    const queue = await readWaiting(chainId, safe, 0n).catch(() => [] as Waiting[]);
    const q = queue.find(x => x.hash.toLowerCase() === h);
    setAhead(queue.find(x => x.tx.nonce === nonce && x.hash.toLowerCase() !== h) ?? null);
    if (!linked) {
      if (!q) return setMissing(true);
      setW({ ...q });
      setValid(await checkSigs(q).catch(() => []));
    } else {
      // merged into what's on screen (it may have been signed here since), never over it
      const more = (q?.sigs ?? []).filter(s => !linked.sigs.some(x => eq(x.owner, s.owner)));
      const ok = more.length ? await checkSigs({ ...linked, sigs: more }).catch(() => []) : [];
      setW(cur => (cur ? { ...cur, label: cur.label ?? q?.label, sigs: [...cur.sigs, ...more.filter(s => !cur.sigs.some(x => eq(x.owner, s.owner)))] } : cur));
      setValid(cur => [...cur, ...ok.filter(s => !cur.some(x => eq(x.owner, s.owner)))]);
    }
    // this browser's own wallet is a signer here: read what it signs now, so Face ID starts straight from the tap
    const me = loadAccount();
    if (me && os.some(o => eq(o, me.address))) setMine(await readChain(chainId, me).catch(() => null));
  }, [chainId, safe, inWallet]);
  useEffect(() => {
    load().catch(e => setError(friendly(e)));
  }, [load]);
  // while it's open: a signature from another device, or it executed somewhere else, shows within seconds
  // (EXPECTATIONS #6). Our queue and the chain only: Safe's service has a quota (api/safe/svc).
  const wRef = useRef(w);
  wRef.current = w;
  useEffect(() => {
    const look = async () => {
      const cur = wRef.current;
      if (document.hidden || running.current || !cur) return;
      const [nonce, queue] = await Promise.all([
        publicClient(chainId).readContract({ address: safe, abi: abi.safe, functionName: "nonce" }).catch(() => null),
        readWaiting(chainId, safe, 0n, { svc: false }).catch(() => [] as Waiting[]),
      ]);
      if (nonce !== null) setChain(c => (c && c.nonce !== nonce ? { ...c, nonce } : c));
      const more = (queue.find(x => x.hash.toLowerCase() === cur.hash.toLowerCase())?.sigs ?? []).filter(s => !cur.sigs.some(x => eq(x.owner, s.owner)));
      if (!more.length) return;
      const ok = await checkSigs({ ...cur, sigs: more }).catch(() => []);
      setW(c => (c ? { ...c, sigs: [...c.sigs, ...more.filter(s => !c.sigs.some(x => eq(x.owner, s.owner)))] } : c));
      setValid(c => [...c, ...ok.filter(s => !c.some(x => eq(x.owner, s.owner)))]);
    };
    const t = setInterval(look, 10_000);
    const back = () => void look();
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", back);
    };
  }, [chainId, safe]);

  // all of one press at once: a wedgie signs as two owners, and adding them one by one from the same `w` kept only the last
  async function add(...ss: Sig[]) {
    if (!w || !chain) return;
    for (const s of ss) if (!chain.owners.some(o => eq(o, s.signer))) throw new Error(`${s.signer} isn't a signer on this wallet.`);
    const next: Waiting = {
      ...w,
      sigs: [...w.sigs.filter(x => !ss.some(s => eq(x.owner, s.signer))), ...ss.map(s => ({ owner: s.signer, signature: sigHex(s) }))],
    };
    setW(next);
    await shareTx(next);
    setValid(await checkSigs(next).catch(() => valid));
    if (!inWallet) history.replaceState(null, "", txLink(next).replace(location.origin, ""));
    setToast("Signed");
  }

  const run = (what: string, fn: () => Promise<void>) => async () => {
    if (running.current) return; // a second tap (the Execute link has no disabled) must not sign or execute twice
    running.current = true;
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (e: any) {
      setError(friendly(e));
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  // Face ID: this browser's wallet key if it's a signer here, else any passkey (worked out from a sign-in)
  const signFace = run("face", async () => {
    if (!w || !chain) return;
    const mine = loadAccount();
    // (where this browser's wallet was upgraded, its signer here is the both-keys one)
    const here = mine && [onChain(mine, chainId).burnerSigner, mine.burnerSigner].find(s => chain.owners.some(o => eq(o, s)));
    if (mine && here) return add(await passkeySign(mine.credentialId, here, w.hash, chainId));
    const { credentialId, candidates } = await recoverKeys();
    const c = candidates.find(k => chain.owners.some(o => eq(o, signerAddress(k.qx, k.qy))));
    if (!c) throw new Error("That passkey isn't a signer on this wallet.");
    await add(await passkeySign(credentialId, signerAddress(c.qx, c.qy), w.hash, chainId));
  });

  // browser-wallet signers already connected here (no popup to find out): the rest show Connect first, then Sign
  const [linked, setLinked] = useState<string[]>([]);
  const ownersKey = chain?.owners.join() ?? "";
  useEffect(() => {
    if (!chain || !hotAvailable()) return;
    let live = true;
    Promise.all(chain.owners.map(async o => ((await hotHas(o).catch(() => false)) ? o.toLowerCase() : null))).then(
      got => live && setLinked(got.filter((x): x is string => !!x)),
    );
    return () => {
      live = false;
    };
  }, [ownersKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const connectWallet = (o: Address) =>
    run("connect", async () => {
      const who = await connectHot([o]);
      setLinked(l => [...l, who.toLowerCase()]);
    });
  // the row's own address: with MetaMask and Rainbow both here, the wallet that holds it is the one asked
  const signWallet = (o: Address) =>
    run("wallet", async () => {
      if (!w) return;
      const who = await connectHot([o]);
      await add(await hotSign(chainId, safe, w.tx, who));
    });

  const signWedgie = run("wedgie", async () => {
    if (!w || !chain) return;
    const wd = await Wedgie.connect();
    try {
      // what is plugged in: a wedgie in Safe Signer (its key's slots), or a post-quantum one (its one owner contract)
      const k = await wd.keys();
      const slots = (k.pq ? [pqWedgieOwner(k.pq)] : wedgieSigners(k.key)).filter(x => chain.owners.some(o => eq(o, x)));
      if (!slots.length) throw new Error("This wedgie isn't a signer on this wallet.");
      const sigs = await wd.sign(chainId, safe, w.tx, w.hash, slots, k.pq ? slots : []);
      await add(...sigs);
    } finally {
      await wd.close();
    }
  });

  // this browser's Instant Wallet is the signer: its own keys sign for it (ERC-1271, as for a site), nothing is sent
  const signMine = run("mine", async () => {
    const me = loadAccount();
    if (!w || !me || !mine || !chain) return;
    const st = mine;
    if (!st.deployed) throw new Error(`Your wallet isn't on ${chainById(chainId)?.name ?? "this network"} yet. Send anything from it there first.`);
    // a 1.5 Safe asks its owner Safe about the tx's hash; a 1.4.1 one (wedgie.dev's) about its bytes, which a 1.5
    // Safe like this wallet can't answer (tested on a Base fork, 10-30): your wallet approves the hash on chain
    // instead (approveHash, a normal send: relay and fee), and its signature is then r = owner, s = 0, v = 1
    if (!chain.version.startsWith("1.5")) {
      const usdc = chainById(chainId)?.usdc;
      const bal = usdc ? await publicClient(chainId).readContract({ address: usdc, abi: abi.erc20, functionName: "balanceOf", args: [me.address] }).catch(() => 0n) : 0n;
      const call = { to: safe, value: 0n, data: encodeFunctionData({ abi: abi.safe, functionName: "approveHash", args: [w.hash] }) };
      try {
        await ownersSend({ account: me, state: st, calls: [call], signers: ownerSigners(st, me), feeToken: bal >= (chainId === 1 ? 10_000_000n : 1_000_000n) ? "usdc" : "eth",
          label: `Sign #${w.tx.nonce} on ${safe}` });
      } catch (e) {
        if (e instanceof Shared) return; // your wallet needs more signers: its own tx page opened; this one counts it once it runs
        throw e;
      }
      return add({ signer: me.address, data: "0x", kind: "approved" });
    }
    const signers = ownerSigners(st, me, true);
    if (usesWedgie(me, st, signers)) throw new Error("Your wallet needs its wedgie too, and a wedgie can't sign for another wallet yet.");
    const sig = await signForSite(me, st, signers, w.hash);
    if (sig.endsWith(ERC6492)) throw new Error(`Your ${bio()} signer isn't on ${chainById(chainId)?.name ?? "this network"} yet. Execute anything from your wallet there first.`);
    await add({ signer: me.address, data: sig, kind: "contract" });
  });

  // enough signatures: the relay sends it (a fee is in an Instant Wallet batch), or your own wallet (you pay the gas)
  const sendRelay = run("send", async () => {
    if (!w) return;
    setPending(null);
    try {
      // the same Execute as Home's card (lib/safe/execute.ts)
      const h = await executeWaiting(w, valid, (chain?.passkeys.length ?? 0) > 1, (s, hash) => (setStage(s), hash && setPending(hash)));
      setSent(h);
      load();
    } finally {
      setStage(null);
    }
  });
  // Remove (as on Home's waiting card): this phone's Face ID signs Safe's delete message
  const remove = run("remove", async () => {
    const me = loadAccount();
    if (!w || !me) return;
    if (!w.sigs.length) forgetLocal(w); // in this browser only: nothing to sign
    else await dropTx(w, await passkeySign(me.credentialId, onChain(me, chainId).burnerSigner, deleteHash(w), chainId));
    setRemoved(true);
  });
  const sendSelf = run("self", async () => {
    if (!w) return;
    const out = startSending(chainId, safe, callsOf(w.tx));
    try {
      const h = await hotSend(chainId, safe, execData(w.tx, allSignatures({ ...w, sigs: valid })));
      sentOut(w.hash, h);
      out.hash(h);
      setPending(h);
      setStage("confirming");
      await waitFor(chainId, h);
      setSent(h);
      load();
    } finally {
      out.done();
      setStage(null);
    }
  });
  // Fund your relay's dark button, only while Execute is what opened it (Reject's must never execute this tx)
  useOfferMine(busy === "send" && hotAvailable() ? () => setTimeout(sendSelf, 200) : null);

  if (removed)
    return (
      <div className="stack">
        <h2>Removed</h2>
        <p className="fine">Off the list. Only Reject stops it for sure.</p>
        {!inWallet && (
          <a className="btn btn-green wide" href="/">
            Open Instant Wallet
          </a>
        )}
      </div>
    );
  if (missing)
    return (
      <div className="stack">
        <h2>Transaction not found</h2>
        <p className="fine">It may have been executed or replaced. Ask for the link again.</p>
        {!inWallet && (
          <a className="btn btn-green wide" href="/">
            Open Instant Wallet
          </a>
        )}
      </div>
    );
  if (!w || !chain)
    return (
      <div className="stack">
        <p className="fine">Loading…</p>
        {error && <ErrorLine text={error} />}
      </div>
    );

  const done = w.tx.nonce < chain.nonce;
  const behind = w.tx.nonce > chain.nonce; // the wallet runs them in order: the one before it goes first (or is rejected)
  const enough = valid.length >= chain.threshold;
  // a Reject is just the relay's fee at another one's number: nothing to reject in it
  const fees = callsOf(w.tx).map(c => relayFee(chainId, c));
  const isReject = fees.length > 0 && fees.every(Boolean);
  // Reject (as on wedgie.dev): the fee alone at this number, so this one can never run.
  // This browser's own wallet: the same two taps as Home's card (Reject, then Sign to reject), signed right here.
  // Anyone else (a signer with only a link): the unsigned reject is made and its own page opens to sign.
  async function reject() {
    if (!w || !chain) return;
    setBusy("reject");
    setError(null);
    try {
      const own = loadAccount();
      if (own && eq(own.address, safe)) {
        if (!rej) {
          const st = await readChain(chainId, own);
          return setRej(await prepareOwners({ account: own, state: st, calls: [], signers: ownerSigners(st, own), feeToken: fees.find(Boolean)?.token === "eth" ? "eth" : "usdc", label: `Reject: ${w.label ?? "transaction"}`, nonce: w.tx.nonce }));
        }
        try {
          bar.watch(rej);
          await finishOwners(rej);
          await load();
        } catch (e) {
          if (!(e instanceof Shared)) throw e; // signed here; its page is open for the other signers
        } finally {
          bar.end();
          setRej(null);
        }
        return;
      }
      const q = await getQuote(chainId, chain.passkeys.length > 1 ? "exec-wedgie" : "exec");
      const t = batch(feeCalls(q, fees.find(Boolean)?.token === "eth" ? "eth" : "usdc"), w.tx.nonce);
      const r: Waiting = { chainId, safe, tx: t, hash: safeTxHash(chainId, safe, t), sigs: [], label: `Reject: ${w.label ?? "transaction"}` };
      await shareTx(r);
      openTx(r);
    } catch (e: any) {
      setError(friendly(e));
    } finally {
      setBusy(null);
    }
  }
  const me = loadAccount();
  const calls: Call[] = eq(w.tx.to, MULTISEND_CALL_ONLY) && w.tx.operation === 1 ? safeUnpack(w.tx.data) : [{ to: w.tx.to, value: w.tx.value, data: w.tx.data }];
  const app = safeAppTxLink(chainId, safe, w.hash);
  const friends = loadSigners(safe);
  const mySlots = me?.wedgie ? wedgieSigners(me.wedgie).map(x => x.toLowerCase()) : [];
  // this phone's key, someone's Face ID (invited, or any passkey when this browser has no wallet), a wedgie, a browser wallet
  const kind = (o: Address): Kind => {
    if (me && (eq(o, me.burnerSigner) || eq(o, onChain(me, chainId).burnerSigner))) return "face";
    if (me && eq(o, me.address)) return "mine";
    if (chain.pq.includes(o.toLowerCase())) return wedgieSupported() ? "wedgie" : "wedgieFar";
    if (chain.contracts.some(c => eq(c, o))) return "safe";
    if (!chain.passkeys.some(p => eq(p, o))) return hotAvailable() ? "wallet" : "other";
    if (mySlots.includes(o.toLowerCase())) return wedgieSupported() ? "wedgie" : "wedgieFar";
    if (friends[o.toLowerCase()]?.passkey) return me ? "person" : "face";
    // an unknown passkey signer: a wedgie this browser never paired, or (on a phone with no wallet here) your Face ID
    return wedgieSupported() ? "wedgie" : me ? "wedgieFar" : "face";
  };

  return (
    <div className="stack">
      {!inWallet && me && (
        <a className="fine" href="/">
          ← My wallet
        </a>
      )}
      <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
        <h2><Words text={headline(w)} chain={w.chainId} /></h2>
        <span className="row" style={{ gap: 6 }}>
          {app && (
            <Eject href={app} title="Open in Safe{Wallet}">
              Safe
            </Eject>
          )}
          <CopyLink link={txLink(w)} />
        </span>
      </div>
      <p className="fine row" style={{ gap: 8 }}>
        <Who address={safe} chain={chainId} size={20} inline /> on <Net chainId={chainId} />
      </p>

      <div className="card stack" style={{ gap: 6 }}>
        <WhatItDoes chainId={chainId} safe={safe} calls={calls} tx={w.tx} />
      </div>

      <div className="card stack" style={{ gap: 8 }}>
        <b>
          Sign · {valid.length} of {chain.threshold}
        </b>
        {chain.owners.map(o => {
          const signed = valid.some(s => eq(s.owner, o));
          const k = kind(o);
          // a wedgie by the address on its own screen (same blockie as the device), never its signer contract
          const shown = (k === "wedgie" || k === "wedgieFar") && chain.homes[o.toLowerCase()] ? chain.homes[o.toLowerCase()] : o;
          // one wedgie press signs all its slots: the button sits on the first one waiting
          // (a post-quantum wedgie is another device or another app: its row has its own button)
          const firstWedgie = chain.pq.includes(o.toLowerCase()) ? o : chain.owners.find(x => kind(x) === "wedgie" && !chain.pq.includes(x.toLowerCase()) && !valid.some(s => eq(s.owner, x)));
          const connect = k === "wallet" && !linked.includes(o.toLowerCase());
          const act = signed || done || enough ? null : k === "face" ? signFace : k === "mine" && mine ? signMine : k === "wedgie" && firstWedgie === o ? signWedgie : k === "wallet" ? (connect ? connectWallet(o) : signWallet(o)) : null;
          return (
            <div key={o} className="keyrow" style={{ padding: 0, minHeight: 42 }}>
              <span className="row" style={{ gap: 8 }}>
                {k === "face" ? (
                  <BioSigner />
                ) : (
                  <Who address={friends[o.toLowerCase()]?.wallet ?? shown} chain={chainId} label={friends[o.toLowerCase()]?.name ?? NAMES[k]} plain={k === "wedgie" || k === "wedgieFar"} />
                )}
              </span>
              {signed ? (
                <span>✓ Signed</span>
              ) : act ? (
                <button className="btn btn-sm btn-green" onClick={act} disabled={!!busy}>
                  {connect ? (busy === "connect" ? "Connecting…" : "Connect") : busy === k ? stageLabel(k === "wedgie" ? "signing-wedgie" : "signing") : "Sign"}
                </button>
              ) : (
                // no button here: say what it takes, never a bare "Waiting" (Austin 11-13). Nothing once it has enough
                done || enough ? null : k === "safe" ? (
                  app ? <Eject href={app} title="Sign it in Safe{Wallet}, connected as that wallet's signer">Sign in Safe</Eject> : <span className="fine">In its own app</span>
                ) : k === "other" ? (
                  <span className="fine">Needs a browser wallet</span>
                ) : (
                  <span className="fine">Waiting</span>
                )
              )}
            </div>
          );
        })}
      </div>

      {sent ? (
        <ExecutedLine href={explorerTx(chainId, sent)} />
      ) : done ? (
        <p className="fine">#{w.tx.nonce.toString()} was already executed or replaced.</p>
      ) : enough && behind ? (
        <p className="fine">Signed. #{chain.nonce.toString()}{w.tx.nonce - chain.nonce > 1n ? ` (and the others before it)` : ""} has to execute or be rejected first.</p>
      ) : null}
      {/* ✕, Reject, Execute: one row, as on Home's waiting card */}
      {!sent && !done && (
        <div style={{ display: "flex", gap: 8 }}>
          {me && chain.owners.some(o => eq(o, me.burnerSigner) || eq(o, onChain(me, chainId).burnerSigner)) && <RemoveX disabled={!!busy} busy={busy === "remove"} onClick={remove} />}
          {!isReject && (
            <button className="btn btn-sm" style={{ flex: "none" }} onClick={reject} disabled={!!busy}>
              {busy === "reject" ? stageLabel(rej ? (bar.stage ?? "signing") : "quote") : rej ? "Sign to reject" : "Reject"}
            </button>
          )}
          {/* where Execute goes, white (not green): an older tx runs first. To that one, or Home's list when it isn't in the queue */}
          {enough && behind && (
            <button className="btn btn-sm" style={{ flex: 1, minWidth: 0 }} disabled={!!busy} onClick={() => (ahead ? openTx(ahead) : goHome())}>
              Go to #{chain.nonce.toString()} first
            </button>
          )}
          {enough && !behind && (
            <button className="btn btn-sm btn-green" style={{ flex: 1, minWidth: 0 }} onClick={sendRelay} disabled={!!busy}>
              {busy === "send" ? stageLabel("sending") : "Execute"}
            </button>
          )}
        </div>
      )}
      {!sent && <Progress stage={bar.stage ?? stage} chainId={chainId} hash={bar.hash ?? pending} />}
      {error && <ErrorLine text={error} />}

      <p className="fine row" style={{ gap: 16, justifyContent: "center", flexWrap: "wrap" }}>
        {enough && !done && !behind && !sent && hotAvailable() && (
          <a href="#" onClick={e => (e.preventDefault(), sendSelf())}>
            {busy === "self" ? stageLabel("sending") : FROM_MINE}
          </a>
        )}
      </p>
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

type Kind = "face" | "mine" | "safe" | "wedgie" | "wedgieFar" | "wallet" | "other" | "person";
// face: <BioSigner> (this device's name for it, Touch ID on a Mac)
const NAMES: Record<Kind, string> = {
  face: "",
  wedgie: "Wedgie",
  wedgieFar: "Wedgie (sign on a computer)",
  wallet: "Browser wallet",
  other: "Browser wallet",
  person: "Someone's passkey",
  mine: "My wallet",
  safe: "Another wallet", // a Safe: it signs from its own app (open this link there)
};

function safeUnpack(data: Hex): Call[] {
  try {
    return unpackMultiSend(data);
  } catch {
    return [];
  }
}

export const isSafeRoute = (chain: string, safe: string) => /^\d+$/.test(chain) && isAddress(safe) && safe !== zeroAddress;
