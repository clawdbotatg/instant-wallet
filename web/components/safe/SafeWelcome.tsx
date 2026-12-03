"use client";

/* eslint-disable @next/next/no-img-element */
import { inApp } from "@/lib/install";
import { Badges } from "../Install";
import { useEffect, useState } from "react";
import { type Address, getAddress, isAddress } from "viem";
import { CHAINS, publicClient } from "@/lib/chains";
import { type Candidate, confirmKey, createPasskey, recoverKeys, walletAppBrowser, webauthnAvailable } from "@/lib/passkey";
import { RECOVERY_MODULES } from "@/lib/safe/config";
import { abi, rolesAddress } from "@/lib/safe/core";
import { type SafeAccount, accountFor, knownAccounts } from "@/lib/safe/state";
import { AddressInput, Band, CopyLink, TimedBar, Who } from "../bits";
import { ErrorLine } from "./WedgieButton";
import { friendly } from "@/lib/friendly";

/** Has this address got code or money anywhere? (Picks the real key out of a login's candidates.) */
/** True as soon as one says true; false once all have said false. */
const firstYes = (ps: Promise<boolean>[]) =>
  new Promise<boolean>(done => {
    let left = ps.length;
    if (!left) done(false);
    for (const p of ps) p.catch(() => false).then(y => (y ? done(true) : --left || done(false)));
  });

async function used(a: SafeAccount): Promise<boolean> {
  // the first network that says yes answers: a slow one (a node over Tor that is still starting, 10 s) never holds
  // up a wallet another network already knows (Austin 11-30). Only an empty wallet waits for them all.
  const checks = CHAINS.map(async c => {
    const pc = publicClient(c.id);
    const [code, bal] = await Promise.all([pc.getCode({ address: a.address }).catch(() => undefined), pc.getBalance({ address: a.address }).catch(() => 0n)]);
    return (!!code && code !== "0x") || bal > 0n;
  });
  if (await firstYes(checks)) return true;
  const p = await fetch(`/api/portfolio?address=${a.address}`).then(r => r.json()).catch(() => null);
  return !!p?.assets?.some((x: { balance: string }) => BigInt(x.balance) > 0n);
}

/**
 * A wallet this signer took over by recovery, from Safe's Transaction Service, checked on chain: the signer is an
 * owner and Candide's recovery is on. Anyone can make a Safe listing someone's signer, so the user confirms it too.
 */
async function ownedBy(signer: Address): Promise<{ wallet: Address; guardians: Address[] } | undefined> {
  let rejected: string[] = [];
  try {
    rejected = JSON.parse(localStorage.getItem("iws.rejected") || "[]");
  } catch {}
  for (const [net, chainId] of [["base", 8453], ["eth", 1]] as const) {
    if (!CHAINS.some(c => c.id === chainId)) continue;
    const j = await fetch(`https://api.safe.global/tx-service/${net}/api/v1/owners/${getAddress(signer)}/safes/`)
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null);
    for (const raw of (j?.safes ?? []) as string[]) {
      const w = getAddress(raw);
      if (rejected.includes(w)) continue;
      const pc = publicClient(chainId);
      const r = (fn: any, args: any[] = [], address: Address = w, ab: any = abi.safe) => pc.readContract({ address, abi: ab, functionName: fn, args } as any).catch(() => null) as Promise<any>;
      const [owners, threshold, mods] = await Promise.all([
        r("getOwners"),
        r("getThreshold"),
        r("getModulesPaginated", ["0x0000000000000000000000000000000000000001", 10n]),
      ]);
      const on = mods ? (mods[0] as string[]).map(m => getAddress(m)) : [];
      const recs = RECOVERY_MODULES.filter(m => on.includes(m));
      const guardians = (await Promise.all(recs.map(m => r("getGuardians", [w], m, abi.recovery)))).flatMap(g => (g ?? []) as string[]);
      // exactly what a just-recovered Instant Wallet looks like: this key alone, Candide (+ its own Roles), nothing else
      const allowed = [...RECOVERY_MODULES, rolesAddress(w)].map(x => x.toLowerCase());
      if (
        owners?.length === 1 &&
        owners[0].toLowerCase() === signer.toLowerCase() &&
        Number(threshold) === 1 &&
        recs.length > 0 &&
        on.every(m => allowed.includes(m.toLowerCase()))
      )
        return { wallet: w, guardians: (guardians ?? []).map((g: string) => getAddress(g)) };
    }
  }
  return undefined;
}

export type Confirm = { account: SafeAccount; guardians: Address[] };

/**
 * Sign in with a passkey already on this device (the picker): its wallet, or `confirm` for a wallet it took over by
 * recovery (the user says yes or no first). Also the address page's Switch account.
 */
export async function signIn(onKey?: () => void): Promise<{ account: SafeAccount } | { confirm: Confirm }> {
  const { credentialId, candidates, pq } = await recoverKeys();
  onKey?.(); // the passkey answered: what's left is reading the networks
  const accts = candidates.map((c: Candidate) => accountFor(credentialId, c.qx, c.qy, undefined, pq));
  // a passkey this browser has opened before: its key is saved, so an empty wallet doesn't need a second Face ID to
  // tell its key from the other candidate (Austin 11-12: a new wallet asked twice on every switch)
  const known = knownAccounts().find(k => k.credentialId === credentialId);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  let pick = accts.length === 1 ? accts[0] : accts.find(c => known && same(c.qx, known.qx) && same(c.qy, known.qy));
  // one read per account for this sign-in: it's a getCode + getBalance on every network
  const seen = new Map<string, Promise<boolean>>();
  const usedOnce = (c: (typeof accts)[number]) => seen.get(c.address) ?? (seen.set(c.address, used(c)), seen.get(c.address)!);
  if (!pick) {
    // the first one a network knows is it: the other candidate is a key nobody holds, so we don't wait to hear it's empty
    const flags = accts.map(usedOnce);
    const any = await firstYes(flags);
    if (any) pick = await Promise.race(flags.map((f, i) => f.then(y => (y ? accts[i] : new Promise<never>(() => {})))));
  }
  // a key that took over another wallet by recovery: its own address is empty, Safe's index knows the wallet
  for (const c of pick ? [pick] : accts) {
    if (await usedOnce(c)) break;
    const w = await ownedBy(c.burnerSigner);
    if (w) return { confirm: { account: accountFor(credentialId, c.qx, c.qy, w.wallet, pq), guardians: w.guardians } };
  }
  if (!pick) {
    const c = await confirmKey(credentialId, candidates); // one more Face ID only when it's ambiguous
    pick = accountFor(credentialId, c.qx, c.qy, undefined, pq);
  }
  return { account: pick };
}

export function SafeWelcome({ onReady, initialConfirm }: { onReady: (a: SafeAccount) => void; initialConfirm?: Confirm | null }) {
  const [busy, setBusy] = useState<"create" | "login" | "recover" | null>(null);
  const [reading, setReading] = useState(false); // the passkey answered, the networks are being read
  const [recovering, setRecovering] = useState(false);
  const [watching, setWatching] = useState(false); // Watch a wallet: any address, read only
  const [wallet, setWallet] = useState<Address | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(initialConfirm ?? null);
  const [error, setError] = useState<string | null>(null);
  const supported = typeof window === "undefined" || webauthnAvailable();

  async function create() {
    setBusy("create");
    setError(null);
    try {
      const pk = await createPasskey("Instant Wallet");
      onReady(accountFor(pk.credentialId, pk.qx, pk.qy, undefined, pk.pq));
    } catch (e: any) {
      setError(friendly(e));
    } finally {
      setBusy(null);
    }
  }

  async function login(quiet = false) {
    setBusy("login");
    setError(null);
    try {
      const r = await signIn(() => setReading(true));
      if ("confirm" in r) setConfirm(r.confirm); // the user says yes or no
      else onReady(r.account);
    } catch (e: any) {
      if (!quiet) setError(friendly(e)); // a prompt nobody asked for, closed: just the welcome page
    } finally {
      setBusy(null);
      setReading(false);
    }
  }

  // Opened by the browser extension (its window is /?ext=1) with no wallet in this browser: the passkey prompt at
  // once, the same as a tap on Select existing passkey (Austin 11-30: the extension's button showed this page).
  // The mark comes off the address first, so a reload or a sign out doesn't ask again.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (!q.has("ext")) return;
    q.delete("ext");
    window.history.replaceState(null, "", window.location.pathname + (q.size ? `?${q}` : "") + window.location.hash);
    if (!initialConfirm && webauthnAvailable()) login(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function recover() {
    if (!wallet) return setError("Paste the wallet's address or name.");
    setBusy("recover");
    setError(null);
    try {
      const pk = await createPasskey("Instant Wallet (recovered)");
      onReady(accountFor(pk.credentialId, pk.qx, pk.qy, wallet, pk.pq));
    } catch (e: any) {
      setError(friendly(e));
    } finally {
      setBusy(null);
    }
  }

  if (confirm)
    return (
      <div className="app">
        <div className="welcome">
          <div className="stack">
            <h1>Is this your wallet?</h1>
            <p>This passkey is a signer on a wallet it took over by recovery:</p>
            <Who address={confirm.account.address} />
            <p className="fine">
              Recovery address:{" "}
              {confirm.guardians.length
                ? confirm.guardians.map((g, i) => (
                    <span key={g}>
                      {i > 0 && ", "}
                      <Who flat plain address={g} size={16} label={g.toLowerCase() === "0xef899e80aa814ab8d8e232f9ed6403a633c727ec" ? "dao.buidlguidl.eth" : undefined} />
                    </span>
                  ))
                : "none"}
              .
              Only say yes if you recognise this wallet. Anyone can make a wallet that lists your signer.
            </p>
          </div>
          <button className="btn btn-green wide" onClick={() => onReady(confirm.account)}>
            Yes, that&apos;s mine
          </button>
          <button
            className="btn wide"
            onClick={() => {
              try {
                const r = JSON.parse(localStorage.getItem("iws.rejected") || "[]");
                localStorage.setItem("iws.rejected", JSON.stringify([...r, confirm.account.address]));
              } catch {}
              setConfirm(null);
            }}
          >
            Not mine
          </button>
        </div>
      </div>
    );

  if (watching) {
    // the wallet opens at /0x…: never saved (SafeApp works out what this browser can sign for it)
    const go = () => (wallet ? window.location.assign(`/${wallet}`) : setError("Paste the wallet's address or name."));
    return (
      <div className="app">
        <div className="welcome">
          <div className="stack">
            <h1>Watch a wallet</h1>
          </div>
          <AddressInput autoFocus onChange={setWallet} onEnter={go} />
          <button className="btn btn-green wide" onClick={go}>
            Go
          </button>
          <button
            className="btn wide"
            onClick={() => {
              setWatching(false);
              setWallet(null);
              setError(null);
            }}
          >
            Back
          </button>
          {error && <ErrorLine text={error} />}
        </div>
      </div>
    );
  }

  if (recovering)
    return (
      <div className="app">
        <div className="welcome">
          <div className="stack">
            <h1>Recover a wallet</h1>
            <p>Lost your phone? Make a new signer here. Your recovery address swaps it in after 7 days (with a wedgie: 14 from your own, 60 from the DAO). Any signer you still have can cancel it.</p>
          </div>
          <AddressInput autoFocus onChange={setWallet} placeholder="Your wallet: 0x… or name.eth" />
          <button className="btn btn-green wide" onClick={recover} disabled={!!busy}>
            {busy === "recover" ? "Making the new signer…" : "Make a new signer"}
          </button>
          <button className="btn wide" onClick={() => setRecovering(false)}>
            Back
          </button>
          {error && <ErrorLine text={error} />}
        </div>
      </div>
    );

  return (
    <div className="app">
      <div className="welcome">
        <img className="mark" src="/mark.png" alt="" />
        <div className="stack">
          <h1>Instant Wallet</h1>
        </div>
        <Band />
        {supported ? (
          <div className="stack">
            <button className="btn btn-green wide" onClick={create} disabled={!!busy}>
              {busy === "create" ? "Making your wallet…" : "Create wallet"}
            </button>
            <button className="btn btn-dark wide" onClick={() => login()} disabled={!!busy}>
              {busy === "login" ? "Opening…" : "Select existing passkey"}
            </button>
            {/* a wait of 5 s or more gets a bar (EXPECTATIONS #2): an empty wallet hears from every network first */}
            {reading && <TimedBar ms={10000} />}
            <button className="btn wide" onClick={() => (setWallet(null), setError(null), setWatching(true))} disabled={!!busy}>
              Watch a wallet
            </button>
            {/* red: it swaps out the wallet's signers (EXPECTATIONS #2, Button colors) */}
            <button className="btn btn-red wide" onClick={() => setRecovering(true)} disabled={!!busy}>
              Recover a wallet
            </button>
          </div>
        ) : (
          <p className="err">This browser can&apos;t use passkeys. Open this page in Safari or Chrome.</p>
        )}
        {error && <ErrorLine text={error} />}
        {error && walletAppBrowser() && (
          <CopyLink green link={location.href} message="Link copied. Paste it into Safari or Chrome." label="Copy link" />
        )}
        <p className="fine">
          An Ethereum wallet in seconds that will last forever:
          <span style={{ display: "block" }}>No seed phrase · Social recovery · Backed by Safe</span>
        </p>
        {/* the app, the extension, and a copy you run yourself (if this site is ever gone, your passkey still opens your wallet there) */}
        {!inApp() && <Badges />}
      </div>
    </div>
  );
}
