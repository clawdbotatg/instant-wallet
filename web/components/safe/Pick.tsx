"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { CHAINS, chainById } from "@/lib/chains";
import { amount as fmtAmount, usd, addressIn } from "@/lib/format";
import type { Signer, SignerOption } from "@/lib/safe/send";
import type { Asset } from "@/lib/types";
import { AddressInput, ChainIcon, Proven, TokenIcon, Words } from "../bits";
import { bio } from "@/lib/passkey";

/** A token you hold, as a select-box row: icon, symbol, and how much (in dollars too). */
export const assetOpt = (a: Asset): Opt => ({
  key: `${a.chainId}:${a.asset.toLowerCase()}`,
  icon: <TokenIcon symbol={a.symbol} asset={a.asset} chainId={a.chainId} logo={a.logo} size={28} />,
  label: a.symbol,
  right: (
    <Proven a={a}>
      {b => (
        <>
          {fmtAmount(b.formatted)} {b.usd !== null && <span style={{ opacity: 0.75 }}>· {usd(b.usd)}</span>}
        </>
      )}
    </Proven>
  ),
  search: `${a.symbol} ${a.name} ${chainById(a.chainId)?.name ?? ""}`,
});

/** A network as a select-box row: its logo and name. */
export const chainOpt = (id: number): Opt => ({
  key: String(id),
  icon: <ChainIcon chainId={id} size={24} />,
  label: chainById(id)?.name ?? String(id),
  search: `${chainById(id)?.name ?? ""} ${chainById(id)?.short ?? ""} ${chainById(id)?.native.symbol ?? ""}`,
});

/** Which network: a select box of every enabled one (type to filter once there are more than a handful). */
export function ChainSelect({ value, onChange, disabled, only }: { value: number; onChange: (chainId: number) => void; disabled?: boolean; only?: number[] }) {
  const ids = only ?? CHAINS.map(c => c.id); // only: the networks an app runs on
  // dark grey, the second button's look (Austin 12-10): the network is a choice you make, not a box you fill in
  return <Select value={chainOpt(value)} options={ids.map(chainOpt)} onPick={k => onChange(Number(k))} filter={ids.length > 5} disabled={disabled} dark />;
}

export type Opt = { key: string; icon?: ReactNode; label: ReactNode; right?: ReactNode; search?: string };

/**
 * A select box: closed, it shows the choice; open, you type in its place to filter and a short list floats over
 * the page below it (↑↓ + Enter, Escape or a tap outside closes). `custom`
 * adds a last row that turns into a paste box (a token's contract address); `onCustom` answers an error or null.
 * `search` also sends what's typed to the parent, which adds what it finds (a token search) to `options`.
 */
export function Select({
  value,
  options,
  onPick,
  placeholder = "Choose",
  filter = true,
  custom,
  search,
  disabled,
  dark,
}: {
  value: Opt | null;
  options: Opt[];
  onPick: (key: string) => void;
  placeholder?: string;
  filter?: boolean;
  custom?: { label: string; placeholder: string; onCustom: (address: string) => Promise<string | null> };
  search?: { onQuery: (q: string) => void; busy: boolean; placeholder: string };
  disabled?: boolean;
  dark?: boolean; // dark grey with white words: the closed box and the rows of its list
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const f = q.trim().toLowerCase();
  const shown = f ? options.filter(o => (o.search ?? "").toLowerCase().includes(f)) : options;
  const close = () => {
    search?.onQuery("");
    setOpen(false);
    setPasting(false);
    setErr(null);
  };
  const pick = (k: string) => {
    onPick(k);
    close();
  };
  const [hi, setHi] = useState(0);
  useEffect(() => setHi(0), [f]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: PointerEvent) => box.current && !box.current.contains(e.target as Node) && close();
    document.addEventListener("pointerdown", out);
    return () => document.removeEventListener("pointerdown", out);
  }, [open]);
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation(); // the select closes, not the sheet
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setHi(i => Math.min(i + 1, shown.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHi(i => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && shown[hi]) pick(shown[hi].key);
  };

  if (!open)
    return (
      <button
        className={`pill select${dark ? " dark" : ""}`}
        disabled={disabled}
        onClick={() => {
          setQ("");
          setOpen(true);
        }}
      >
        <span className="row">
          {value?.icon}
          {value ? <b>{value.label}</b> : <span className="fine">{placeholder}</span>}
        </span>
        <span className="fine row" style={{ gap: 6 }}>
          {value?.right} ▾
        </span>
      </button>
    );

  return (
    <div ref={box} className="stack" style={{ gap: 6, position: "relative" }}>
      {pasting ? (
        <AddressInput
          autoFocus
          initial={pasted}
          placeholder={custom?.placeholder}
          onChange={async a => {
            setErr(null);
            if (!a || !custom) return;
            setPasted(a);
            const bad = await custom.onCustom(a);
            if (bad) setErr(bad);
            else close();
          }}
          inside={
            <button className="pill" aria-label="Close" onClick={close}>
              ▴
            </button>
          }
        />
      ) : filter ? (
        <div className="input" style={{ minHeight: 50 }}>
          <input key="filter" autoFocus value={q} onChange={e => (setQ(addressIn(e.target.value)), search?.onQuery(addressIn(e.target.value).trim()))} onKeyDown={keys} placeholder={search?.placeholder ?? "Type to filter"} autoCapitalize="none" autoCorrect="off" spellCheck={false} style={{ fontSize: 16, padding: "10px 0" }} />
          <button className="pill" aria-label="Close" onClick={close}>
            ▴
          </button>
        </div>
      ) : null}
      {err && <span className="err">{err}</span>}
      {!pasting && (
        <div className="picker drop" style={filter ? undefined : { top: 0 }}>
          {shown.length === 0 && !search?.busy && <p className="fine center">Nothing matches “{q}”</p>}
          {shown.map((o, i) => (
            <button
              key={o.key}
              className={`pill${dark ? " dark" : ""}${o.key === value?.key ? " on" : ""}`}
              style={{ justifyContent: "space-between", height: 46, outline: i === hi && f ? "2px solid var(--ink)" : undefined }}
              onMouseEnter={() => setHi(i)}
              onClick={() => pick(o.key)}
            >
              <span className="row">
                {o.icon} <b>{o.label}</b>
              </span>
              <span>{o.right}</span>
            </button>
          ))}
          {search?.busy && f && <p className="fine center">Searching…</p>}
          {custom && (
            <button
              className="pill"
              style={{ height: 46 }}
              onClick={() => {
                setPasted("");
                setPasting(true);
              }}
            >
              <b>{custom.label}</b>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Which owners sign, when there's more than one way: "Face ID + Wedgie 2/3", "Face ID + 0x12ab…cdef 2/3", … */
export function SignerChoice({ options, value, onChange, disabled, note, label }: { options: SignerOption[]; value: Signer[]; onChange: (s: Signer[]) => void; disabled?: boolean; note?: string; label?: string /* who signs, in words (signerLabel): a browser wallet is its address, not Face ID */ }) {
  const same = (a: Signer[], b: Signer[]) => a.length === b.length && a.every(k => b.some(x => x.toLowerCase() === k.toLowerCase()));
  const on = options.find(o => same(o.signers, value));
  const later = note ?? on?.later;
  if (options.length < 2)
    return (
      <span className="stack" style={{ gap: 2, justifyItems: "end" }}>
        <span>{on ? <Words text={on.label} /> : label ? <Words text={label} /> : value.length === 1 ? bio() : "…"}</span>
        {later && <span className="fine">{later}</span>}
      </span>
    );
  const off = options.filter(o => !o.ready);
  return (
    <span className="stack signers" style={{ gap: 6, justifyItems: "end" }}>
      <span className="row" style={{ gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
        {options.map(o => (
          <button
            key={o.signers.join("+")}
            className={`pill ${same(o.signers, value) ? "on" : ""}`}
            disabled={disabled || !o.ready}
            onClick={() => onChange(o.signers)}
          >
            <Words text={o.label} /> <span className="fine">{o.signers.length} of {o.of}</span>
          </button>
        ))}
      </span>
      {later && <span className="fine">{later}</span>}
      {off.map(o => (
        <span key={o.signers.join("+")} className="fine">
          <Words text={o.label} />: {o.why}
        </span>
      ))}
    </span>
  );
}
