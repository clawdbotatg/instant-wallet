"use client";

import { useEffect, useState } from "react";
import { type Address, type Hex, encodeFunctionData } from "viem";
import { CHAINS, chainById, explorerTx, publicClient } from "@/lib/chains";
import { DAO, RECOVERY_7D, RECOVERY_DAYS, RECOVERY_MODULES, SAFE_FACTORY } from "@/lib/safe/config";
import { abi, deploySafeCall, safeAddress } from "@/lib/safe/core";
import { waitFor } from "@/lib/safe/send";
import { Eject, Net, AddressInput, Band, Who, Words, copy, useToast } from "../bits";
import { when as when_ } from "@/lib/format";
import { ErrorLine } from "./WedgieButton";
import { ChainSelect } from "./Pick";
import { friendly } from "@/lib/friendly";

const eth = () => (typeof window === "undefined" ? undefined : (window as any).ethereum);

/** Send one transaction from the connected browser wallet (it pays the gas). */
async function sendFromWallet(chainId: number, to: Address, data: Hex): Promise<Hex> {
  if (!eth()) throw new Error("No browser wallet here. Open this page in a browser with a wallet extension.");
  const [from] = await eth().request({ method: "eth_requestAccounts" });
  const want = "0x" + chainId.toString(16);
  if ((await eth().request({ method: "eth_chainId" })) !== want) await eth().request({ method: "wallet_switchEthereumChain", params: [{ chainId: want }] });
  return eth().request({ method: "eth_sendTransaction", params: [{ from, to, data }] });
}

/**
 * The recovery address's tool. Three steps, each one transaction from the recovery address's own wallet:
 *   0. (only if the wallet was never deployed on this chain) deploy it from its first setup: needs the wallet card's burner signer
 *   1. start: confirmRecovery(wallet, [new key], 1, true) on the module the recovery address is on — the wait starts
 *      (14 days for the owner's own address; the DAO 7, or 60 with a wedgie); the owner gets an alert and can cancel
 *   2. after the wait, anyone: finalizeRecovery(wallet)
 * The DAO is a Safe: it pastes the calldata shown here into Safe{Wallet}'s transaction builder.
 */
export function RecoverTool() {
  const q = typeof window === "undefined" ? null : new URLSearchParams(window.location.search);
  const [chainId, setChainId] = useState(CHAINS[0].id);
  const [w, setW] = useState<Address | null>(null); // the wallet
  const [newKey, setNewKey] = useState<Address | null>(null);
  // the new signer is whoever's key this is: a link (?owner=) can come from anyone, recovery addresses are public.
  // Start waits until they've checked it with the owner by voice (audit 11-13, WEB-6)
  const [voiced, setVoiced] = useState<string | null>(null);
  const checked = !!newKey && voiced === newKey;
  const [original, setOriginal] = useState<Address | null>(null);
  type Mod = { module: Address; guardians: Address[]; executeAfter: number; newOwners: Address[] };
  const [info, setInfo] = useState<{ deployed: boolean; mods: Mod[] } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [txUrl, setTxUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [running, setRunning] = useState(false); // one at a time: Start, Finish and Deploy are off while one runs
  const [toast, setToast] = useToast();

  useEffect(() => {
    if (!w) return setInfo(null);
    const pc = publicClient(chainId);
    let live = true; // switching chain or wallet mid-read must not show the old one's state
    setInfo(null);
    (async () => {
      const code = await pc.getCode({ address: w }); // a failed read is not "no wallet here"
      const deployed = !!code && code !== "0x";
      if (!deployed) return live && setInfo({ deployed, mods: [{ module: RECOVERY_7D, guardians: [DAO], executeAfter: 0, newOwners: [] }] });
      const mods = await Promise.all(
        RECOVERY_MODULES.map(async module => {
          const [on, g, r] = await Promise.all([
            pc.readContract({ address: w, abi: abi.safe, functionName: "isModuleEnabled", args: [module] }).catch(() => false),
            pc.readContract({ address: module, abi: abi.recovery, functionName: "getGuardians", args: [w] }).catch(() => []),
            pc.readContract({ address: module, abi: abi.recovery, functionName: "getRecoveryRequest", args: [w] }).catch(() => null),
          ]);
          return { on, module, guardians: [...(g as Address[])], executeAfter: r ? Number((r as any).executeAfter) * 1000 : 0, newOwners: r ? [...(r as any).newOwners] : [] };
        }),
      );
      if (live) setInfo({ deployed, mods: mods.filter(m => m.on && m.guardians.length) });
    })().catch(e => live && setError(friendly(e)));
    return () => {
      live = false;
    };
  }, [w, chainId, tick]);

  const startData = w && newKey ? encodeFunctionData({ abi: abi.recovery, functionName: "confirmRecovery", args: [w, [newKey], 1n, true] }) : null;
  const finalizeData = w ? encodeFunctionData({ abi: abi.recovery, functionName: "finalizeRecovery", args: [w] }) : null;

  async function run(to: Address, data: Hex, what: string) {
    setError(null);
    setMsg(`${what}: sign in your browser wallet…`);
    setTxUrl(null);
    setRunning(true);
    try {
      const hash = await sendFromWallet(chainId, to, data);
      setMsg(`${what}: executing…`);
      setTxUrl(explorerTx(chainId, hash) ?? null);
      await waitFor(chainId, hash); // throws when it failed on the network
      setMsg(`${what}: ✓ Executed`);
      setTick(t => t + 1);
    } catch (e: any) {
      setMsg(null);
      setError(friendly(e));
    } finally {
      setRunning(false);
    }
  }

  const names = (gs: readonly Address[], sep: string) =>
    gs.map((g, i) => (
      <span key={g}>
        {i > 0 && sep}
        <Who flat plain address={g} size={16} label={g.toLowerCase() === DAO.toLowerCase() ? "dao.buidlguidl.eth" : undefined} />
      </span>
    ));
  const pending = info?.mods.filter(m => m.executeAfter > 0) ?? [];
  const due = pending.some(m => Date.now() >= m.executeAfter); // green is on Finish then, not on Start

  return (
    <div className="app">
      <h1>Recover a wallet</h1>
      <p className="fine">For a wallet&apos;s recovery address: the DAO, a paper seed opened in a wallet, a friend. You swap in their new signer after 14 days (the DAO: 7, or 60 with a wedgie). Any signer they still have can cancel it.</p>
      <Band />
      <ChainSelect value={chainId} onChange={setChainId} />
      <div className="field">
        <label>The wallet</label>
        <AddressInput autoFocus={!q?.get("wallet")} initial={q?.get("wallet") ?? ""} onChange={setW} chain={chainId} />
      </div>
      {info && (
        <p className="fine">
          On <Net chainId={chainId} />: {info.deployed ? "deployed" : "not deployed yet"}. Recovery:{" "}
          {info.mods.length ? info.mods.map((m, i) => <span key={m.module}>{i > 0 && ", "}{names(m.guardians, ", ")} ({RECOVERY_DAYS[m.module]} days)</span>) : "none"}.
          {pending.map(m => (
            <span key={m.module}>
              {" "}
              <Words text={`A recovery to ${m.newOwners.join(", ")} is pending until ${when_(m.executeAfter)}.`} chain={chainId} />
            </span>
          ))}
        </p>
      )}

      {info && !info.deployed && (
        <div className="card stack">
          <b>0. Deploy it here first</b>
          <p className="fine">It was never used on <Net chainId={chainId} />. Paste their old Instant Wallet signer.</p>
          <AddressInput onChange={setOriginal} placeholder="Old signer: 0x… or name.eth" chain={chainId} />
          {original && w && safeAddress(original) !== w && <p className="err">That signer doesn&apos;t make this wallet.</p>}
          <button
            className="btn btn-green wide"
            disabled={running || !w || !original || safeAddress(original) !== w}
            onClick={() => original && run(SAFE_FACTORY, deploySafeCall(original).data, "Deploy")}
          >
            Deploy from my wallet
          </button>
        </div>
      )}

      <div className="card stack">
        <b>1. Start the recovery</b>
        <AddressInput initial={q?.get("owner") ?? ""} onChange={setNewKey} placeholder="Their new signer: 0x… or name.eth" chain={chainId} />
        {newKey && (
          <div className="stack" style={{ gap: 6 }}>
            <Who plain address={newKey} chain={chainId} />
            <p className={checked ? "fine" : "err"}>
              {q?.get("owner") && q.get("owner")!.toLowerCase() === newKey.toLowerCase() ? "From a link. " : ""}
              This signer gets the wallet. Call the owner: check the picture and {newKey.slice(-4)} by voice.
            </p>
            <button className="btn wide" disabled={checked} onClick={() => setVoiced(newKey)}>
              {checked ? "Checked" : "I checked it by voice"}
            </button>
          </div>
        )}
        {info?.mods.map((m, i) => (
          <button key={m.module} className={`btn ${i === 0 && info.deployed && !due && checked ? "btn-green" : ""} wide`} disabled={running || !startData || !info.deployed || !checked} onClick={() => startData && run(m.module, startData, "Start")}>
            Start as {names(m.guardians, " or ")} ({RECOVERY_DAYS[m.module]} days)
          </button>
        ))}
        {startData && checked && info?.mods.some(m => m.guardians.some(g => g.toLowerCase() === DAO.toLowerCase())) && (
          <button
            className="pill"
            onClick={async () => setToast((await copy(`chain ${chainById(chainId)?.name} (${chainId})\nto ${info.mods.find(m => m.guardians.some(g => g.toLowerCase() === DAO.toLowerCase()))!.module}\nvalue 0\ndata ${startData}`)) ? "Copied" : "Couldn't copy")}
          >
            Copy as a Safe transaction (for the DAO)
          </button>
        )}
      </div>

      <div className="card stack">
        <b>2. Finish, after the wait</b>
        {pending.length ? (
          pending.map(m => (
            <button key={m.module} className={`btn wide ${Date.now() >= m.executeAfter ? "btn-green" : ""}`} disabled={running || Date.now() < m.executeAfter || !finalizeData} onClick={() => finalizeData && run(m.module, finalizeData, "Finish")}>
              {Date.now() >= m.executeAfter ? "Finish the recovery" : `Ready ${when_(m.executeAfter)}`}
            </button>
          ))
        ) : (
          <button className="btn wide" disabled>
            Nothing pending
          </button>
        )}
      </div>
      {msg && (
        <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
          <p className="fine">{msg}</p>
          {txUrl && <Eject href={txUrl} />}
        </div>
      )}
      {error && <ErrorLine text={error} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
