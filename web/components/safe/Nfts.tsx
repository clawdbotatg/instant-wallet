"use client";

/* eslint-disable @next/next/no-img-element */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { loadHiddenNfts, saveHiddenNfts } from "@/lib/store";
import { viaHome } from "@/lib/local";
import type { Nft } from "@/lib/types";
import { Fold, Net, Sheet } from "../bits";

/** The wallet's NFTs as a grid under the coins; tap one to see it big (a sheet). Hide works per collection. View only (no send yet). */
export function NftGrid({ address }: { address: string }) {
  const [nfts, setNfts] = useState<Nft[] | null>(null);
  const [open, setOpen] = useState<Nft | null>(null);
  const [hidden, setHiddenState] = useState<string[]>([]);
  const [showHidden, setShowHidden] = useState(false);
  const [broken, setBroken] = useState<string[]>([]); // images that failed to load: dropped from the grid
  // the local copy's own indexer, reading a wallet for the first time: how far, 0 to 1 (null: done)
  const [indexing, setIndexing] = useState<number | null>(null);
  useEffect(() => {
    setHiddenState(loadHiddenNfts());
    setNfts(null); // another wallet's stay with it
    let soon: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      fetch(`/api/nfts?address=${address}`, { cache: "no-store" })
        .then(r => r.json())
        .then(j => {
          // `late`: networks that didn't answer this time. Their rows stay as they were
          if (j?.nfts) setNfts(was => [...j.nfts, ...(was ?? []).filter(n => j.late?.includes(n.chainId))]);
          setIndexing(typeof j?.indexing === "number" ? j.indexing : null);
          clearTimeout(soon);
          if (typeof j?.indexing === "number") soon = setTimeout(load, 3_000);
        })
        .catch(() => {});
    load();
    window.addEventListener("instantwallet:refresh", load);
    // a new one shows without a reload (EXPECTATIONS #6). The server keeps a wallet's answer for a minute, so this
    // is one Alchemy call a minute at most
    const t = setInterval(() => document.hidden || load(), 30_000);
    const back = () => document.hidden || load();
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(t);
      clearTimeout(soon);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("instantwallet:refresh", load);
    };
  }, [address]);
  const setHidden = (h: string[]) => {
    saveHiddenNfts(h);
    setHiddenState(h);
  };
  const keyOf = (n: Nft) => `${n.chainId}:${n.contract}`.toLowerCase();
  if (!nfts?.length && indexing === null) return null;
  if (!nfts) return null;
  const shown = nfts.filter(n => !hidden.includes(keyOf(n)));
  const hiddenOnes = nfts.filter(n => hidden.includes(keyOf(n)));
  const idOf = (n: Nft) => `${n.chainId}:${n.contract}:${n.tokenId}`;
  const grid = (list: Nft[]) => (
    <div className="nft-grid">
      {list.filter(n => !broken.includes(idOf(n))).map(n => (
        <button key={idOf(n)} className="nft" aria-label={n.name} onClick={() => setOpen(n)}>
          <img src={viaHome(n.thumb)} alt="" loading="lazy" onError={() => setBroken(b => [...b, idOf(n)])} />
        </button>
      ))}
    </div>
  );
  const isHidden = open && hidden.includes(keyOf(open));
  return (
    <div className="card nfts">
      {indexing !== null && (
        <div className="stack">
          <p className="fine">Indexing your NFTs…</p>
          <div className="progress">
            <div style={{ width: `${Math.max(2, Math.round(indexing * 100))}%` }} />
          </div>
        </div>
      )}
      {shown.length > 0 && <Fold count={shown.length}>{grid(shown)}</Fold>}
      {hiddenOnes.length > 0 && (
        <button className="hidden-link fine" onClick={() => setShowHidden(!showHidden)}>
          {showHidden ? "Close" : `${hiddenOnes.length} hidden`}
        </button>
      )}
      {showHidden && grid(hiddenOnes)}
      {open && createPortal(
        <Sheet onClose={() => setOpen(null)}>
          <div className="stack">
            <img className="nft-big" src={viaHome(open.image)} alt={open.name} />
            <div>
              <h2>{open.name}</h2>
              <p className="fine">
                {open.collection} · <Net chainId={open.chainId} />
                {open.type === "ERC1155" && open.balance !== "1" ? ` · ${open.balance} of them` : ""}
              </p>
            </div>
            <button
              className="btn wide"
              onClick={() => {
                setHidden(isHidden ? hidden.filter(k => k !== keyOf(open)) : [...hidden, keyOf(open)]);
                setOpen(null);
              }}
            >
              {isHidden ? "Show this collection" : "Hide this collection"}
            </button>
          </div>
        </Sheet>,
        document.body,
      )}
    </div>
  );
}
