"use client";

/* eslint-disable @next/next/no-img-element */
import { useEffect, useState } from "react";
import { type Address, type Hash, type Hex, createWalletClient, formatUnits, parseAbi, toHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { isXdai, retireBurnerKey } from "@/lib/brand";
import { type OldSafe, findOldSafes, sweepOldSafe } from "@/lib/oldSafes";
import { CHAINS, nativeSymbol, publicClient, rpcTransport } from "@/lib/chains";
import { AUTH_TYPES, type ClaimAuth, claimKey, usdc3009 } from "@/lib/claim";
import { ETH_DUST } from "@/lib/claimBatch";
import { amount as fmtAmount, usd } from "@/lib/format";
import { abi } from "@/lib/safe/core";
import { getQuote, waitFor } from "@/lib/safe/send";
import { relayJson } from "@/lib/safe/relayFund";
import { createPasskey } from "@/lib/passkey";
import { type SafeAccount, accountFor, loadAccount, saveAccount } from "@/lib/safe/state";
import type { Asset, Nft } from "@/lib/types";
import { CopyAddress, Money, Net, TimedBar, Who } from "./bits";
import { ErrorLine } from "./safe/WedgieButton";
import { SafeWelcome } from "./safe/SafeWelcome";
import { friendly } from "@/lib/friendly";

type OnChain = { chainId: number; usdc: bigint; eth: bigint; unread?: boolean }; // unread: that network didn't answer, its zeros mean nothing
const STORE = "iw.claim"; // the key survives a reload while the passkey is made, never the address bar

/** What's on a card: USDC and ETH on each network. */
async function read(addr: Address): Promise<OnChain[]> {
  return Promise.all(
    CHAINS.map(async c => {
      const pc = publicClient(c.id);
      const [usdc, eth] = await Promise.all([
        c.usdc ? (pc.readContract({ address: c.usdc, abi: abi.erc20, functionName: "balanceOf", args: [addr] }) as Promise<bigint>).catch(() => null) : 0n,
        // Arc's native balance is its USDC again: count it once
        c.nativeIsUsdc ? 0n : pc.getBalance({ address: addr }).catch(() => null),
      ]);
      return { chainId: c.id, usdc: usdc ?? 0n, eth: !eth || eth < ETH_DUST ? 0n : eth, ...(usdc === null || eth === null ? { unread: true } : {}) };
    }),
  );
}

/** USDC: two signed transfers (all but the fee to `to`, the fee to the relay), the relay submits them.
 *  Less than the fee on this network: 0, it stays on the card (as claimEth does), and the other networks go on. */
async function claimUsdc(key: Hex, chainId: number, balance: bigint, to: Address): Promise<bigint> {
  const c = CHAINS.find(x => x.id === chainId)!;
  const card = privateKeyToAccount(key);
  const q = await getQuote(chainId, "claim");
  const fee = BigInt(q.feeUsdc);
  if (balance <= fee) return 0n;
  const pc = publicClient(chainId);
  const [name, version] = await Promise.all([
    pc.readContract({ address: c.usdc!, abi: usdc3009, functionName: "name" }),
    pc.readContract({ address: c.usdc!, abi: usdc3009, functionName: "version" }),
  ]);
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const sign = async (dest: Address, value: bigint): Promise<ClaimAuth> => {
    const nonce = toHex(crypto.getRandomValues(new Uint8Array(32)));
    const msg = { from: card.address, to: dest, value, validAfter: 0n, validBefore, nonce };
    const sig = await card.signTypedData({
      domain: { name, version, chainId, verifyingContract: c.usdc! },
      types: AUTH_TYPES,
      primaryType: "TransferWithAuthorization",
      message: msg,
    });
    return {
      from: card.address,
      to: dest,
      value: value.toString(),
      validAfter: "0",
      validBefore: validBefore.toString(),
      nonce,
      r: `0x${sig.slice(2, 66)}` as Hex,
      s: `0x${sig.slice(66, 130)}` as Hex,
      v: parseInt(sig.slice(130, 132), 16),
    };
  };
  const auths = [await sign(to, balance - fee), await sign(q.relayer, fee)];
  const { ok, status, j } = await relayJson(chainId, "/api/safe/relay", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chainId, kind: "claim", auths }),
  });
  if (!ok) throw new Error(j.error === "fee too low" ? "Gas went up. Try again." : j.error || `relay: ${status}`);
  await waitFor(chainId, j.hash);
  return balance - fee;
}

/** Any other token (Share puts a little ETH on the card for this): the card sends it, paying its own gas. */
async function claimToken(key: Hex, t: Asset, to: Address): Promise<void> {
  const c = CHAINS.find(x => x.id === t.chainId)!;
  const card = privateKeyToAccount(key);
  const pc = publicClient(t.chainId);
  const wc = createWalletClient({ account: card, chain: c.chain, transport: rpcTransport(t.chainId) });
  const bal = (await pc.readContract({ address: t.asset, abi: abi.erc20, functionName: "balanceOf", args: [card.address] })) as bigint;
  if (bal === 0n) return;
  const hash = await wc.writeContract({ address: t.asset, abi: abi.erc20, functionName: "transfer", args: [to, bal], chain: c.chain }).catch((e: any) => {
    throw new Error(/insufficient funds/i.test(String(e?.message)) ? `No ${c.native.symbol} on the card to move the ${t.symbol}.` : e?.shortMessage || e?.message);
  });
  await waitFor(t.chainId, hash);
}

/** NFTs on an old key (xdai.io): the key sends each one, paying its own gas. All sent first, then all waited for. */
async function claimNfts(key: Hex, nfts: Nft[], to: Address): Promise<number> {
  let moved = 0;
  for (const chainId of [...new Set(nfts.map(n => n.chainId))]) {
    const c = CHAINS.find(x => x.id === chainId)!;
    const card = privateKeyToAccount(key);
    const pc = publicClient(chainId);
    const wc = createWalletClient({ account: card, chain: c.chain, transport: rpcTransport(chainId) });
    let nonce = await pc.getTransactionCount({ address: card.address, blockTag: "pending" });
    const sent: Hash[] = [];
    for (const n of nfts.filter(x => x.chainId === chainId)) {
      const call =
        n.type === "ERC1155"
          ? { address: n.contract, abi: nftAbi, functionName: "safeTransferFrom" as const, args: [card.address, to, BigInt(n.tokenId), BigInt(n.balance || "1"), "0x"] as const }
          : { address: n.contract, abi: nftAbi, functionName: "transferFrom" as const, args: [card.address, to, BigInt(n.tokenId)] as const };
      const h = await wc.writeContract({ ...(call as any), chain: c.chain, nonce }).catch(() => null); // one that won't move doesn't stop the rest
      if (h) {
        sent.push(h);
        nonce++;
      }
    }
    for (const h of sent) if ((await pc.waitForTransactionReceipt({ hash: h }).catch(() => null))?.status === "success") moved++;
  }
  return moved;
}

/** The 2020 UNI airdrop, unclaimed (/api/uni): the old key claims it to itself, then it's swept like any token. */
type UniClaim = { index: number; amount: string; proof: Hex[] };
const UNI: Address = "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984";
async function claimUni(key: Hex, u: UniClaim, to: Address): Promise<void> {
  const card = privateKeyToAccount(key);
  const c = CHAINS.find(x => x.id === 1)!;
  const wc = createWalletClient({ account: card, chain: c.chain, transport: rpcTransport(1) });
  const hash = await wc.writeContract({
    address: "0x090D4613473dEE047c3f2706764f49E0821D256e",
    abi: parseAbi(["function claim(uint256 index, address account, uint256 amount, bytes32[] merkleProof)"]),
    functionName: "claim",
    args: [BigInt(u.index), card.address, BigInt(u.amount), u.proof],
    chain: c.chain,
  });
  await waitFor(1, hash);
  await claimToken(key, { chainId: 1, asset: UNI, symbol: "UNI" } as Asset, to);
}

const nftAbi = parseAbi([
  "function transferFrom(address from, address to, uint256 tokenId)",
  "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
]);

async function oldNfts(addr: Address): Promise<Nft[]> {
  const j = await fetch(`/api/nfts?address=${addr}&all=1`, { cache: "no-store" }).then(r => r.json()).catch(() => null);
  return (j?.nfts ?? []) as Nft[];
}

/** Every token on the card other than USDC and the native coin (those two are read straight from the chain), and
 *  each network's native coin price (ETH, xDAI, POL…). Null if the portfolio didn't load. */
async function others(addr: Address): Promise<{ tokens: Asset[]; nativeUsd: Record<number, number> } | null> {
  const p = await fetch(`/api/portfolio?address=${addr}`, { cache: "no-store" }).then(r => r.json()).catch(() => null);
  if (!p?.assets) return null;
  const nativeUsd: Record<number, number> = {};
  for (const a of p.assets as Asset[]) if (a.asset === zeroAddress && a.price) nativeUsd[a.chainId] = a.price;
  const tokens = (p.assets as Asset[]).filter(a => {
    const usdc = CHAINS.find(c => c.id === a.chainId)?.usdc?.toLowerCase();
    return a.asset !== zeroAddress && a.asset.toLowerCase() !== usdc && BigInt(a.balance) > 0n;
  });
  return { tokens, nativeUsd };
}

/** An old Burner Wallet's address holds years of spam airdrops: only tokens worth a cent are moved. */
const worthMoving = (t: Asset) => (t.usd ?? 0) >= 0.01;

/** ETH: the card pays its own gas and sends the rest. Dust that can't pay for a transfer stays. */
async function claimEth(key: Hex, chainId: number, to: Address): Promise<bigint> {
  const c = CHAINS.find(x => x.id === chainId)!;
  const card = privateKeyToAccount(key);
  const pc = publicClient(chainId);
  const wc = createWalletClient({ account: card, chain: c.chain, transport: rpcTransport(chainId) });
  const [bal, fees] = await Promise.all([pc.getBalance({ address: card.address }), pc.estimateFeesPerGas()]);
  const gas = await pc.estimateGas({ account: card.address, to, value: 1n }).catch(() => 50_000n);
  const maxFee = fees.maxFeePerGas;
  const cost = gas * maxFee + (chainId === 1 ? 0n : 1_000_000_000_000n); // an L2's L1 data fee: 0.000001 ETH
  if (bal <= cost) return 0n;
  const hash = await wc.sendTransaction({ to, value: bal - cost, gas, maxFeePerGas: maxFee, maxPriorityFeePerGas: fees.maxPriorityFeePerGas, chain: c.chain });
  await waitFor(chainId, hash);
  return bal - cost;
}

/**
 * /pk#0x<key> (or /claim#<key>): see what's on the card, make a wallet if this phone has none, move it all in.
 * `burner`: the same move for an old Burner Wallet key found in this domain's storage (xdai.io, lib/brand.ts).
 */
export function Claim({ burner }: { burner?: { key: Hex; onDone: () => void } } = {}) {
  const [key, setKey] = useState<Hex | null | undefined>(undefined);
  const [acct, setAccount] = useState<SafeAccount | null | undefined>(undefined);
  const account = acct;
  const [onChain, setOnChain] = useState<OnChain[] | null>(null);
  const [tokens, setTokens] = useState<Asset[]>([]);
  const [nfts, setNfts] = useState<Nft[]>([]); // xdai.io: the old key's NFTs (Burner badges and the like)
  const [safes, setSafes] = useState<OldSafe[]>([]); // xdai.io: the old Burner's optional Safes this key owns (lib/oldSafes.ts)
  const [uni, setUni] = useState<UniClaim | null>(null); // xdai.io: an unclaimed 2020 UNI airdrop on the old key
  const [nativeUsd, setNativeUsd] = useState<Record<number, number> | null>(null);
  const [looked, setLooked] = useState(false); // NFTs, old Safes and the airdrop are in (or didn't answer)
  const [busy, setBusy] = useState(false);
  const [sweeping, setSweeping] = useState(false); // past Face ID, the coins are moving: the progress bar runs
  const [done, setDone] = useState<number | null>(null); // the $ claimed
  const [left, setLeft] = useState<{ chainId: number; usdc: bigint }[]>([]); // USDC under the fee: it stayed on the card
  const [error, setError] = useState<string | null>(null);
  const [xdai, setXdai] = useState(false); // xdai.io: an old Burner key or card becomes an Instant Wallet

  useEffect(() => {
    setXdai(isXdai());
    if (burner) {
      setKey(burner.key);
      setAccount(loadAccount());
      return;
    }
    let k = claimKey(window.location.hash, true);
    try {
      if (k) sessionStorage.setItem(STORE, k);
      else k = claimKey(sessionStorage.getItem(STORE) || "");
    } catch {}
    // out of the address bar and the history: a shared screenshot or a synced tab shouldn't carry the money
    if (window.location.hash) history.replaceState(null, "", window.location.pathname);
    setKey(k);
    setAccount(loadAccount());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const over = done !== null;
  useEffect(() => {
    if (!key || busy || over) return; // not while it's moving, not once it's done
    const addr = privateKeyToAccount(key).address;
    const load = () => {
      // a network that didn't answer keeps what it showed
      read(addr).then(l => setOnChain(was => l.map(c => (c.unread ? { ...(was?.find(x => x.chainId === c.chainId) ?? c), unread: true } : c)))).catch(() => {});
      if (burner || isXdai()) {
        Promise.allSettled([
          oldNfts(addr).then(setNfts),
          findOldSafes(addr).then(setSafes),
          fetch(`/api/uni?address=${addr}`)
            .then(r => r.json())
            .then(j => setUni(j?.index !== undefined ? j : null)),
        ]).then(() => setLooked(true));
      }
      others(addr).then(o => {
        if (!o) return;
        setTokens(burner || isXdai() ? o.tokens.filter(worthMoving) : o.tokens);
        setNativeUsd(o.nativeUsd);
      });
    };
    load();
    const t = setInterval(() => document.hidden || load(), 5_000);
    return () => clearInterval(t);
  }, [key, busy, over]); // eslint-disable-line react-hooks/exhaustive-deps

  // an old Burner key with nothing on it (once the token list is in too): straight on to the wallet
  const burnerEmpty =
    !!burner && looked && onChain !== null && nativeUsd !== null && tokens.length === 0 && nfts.length === 0 && safes.length === 0 && !uni && onChain.every(c => c.usdc === 0n && c.eth === 0n);
  useEffect(() => {
    if (burnerEmpty && done === null && !busy) burner!.onDone(); // the key stays: anything not read shows on the next visit
  }, [burnerEmpty, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  if (key === undefined || account === undefined) return null;
  if (!key)
    return (
      <div className="app">
        <div className="welcome">
          <h1>Claim</h1>
          <p className="err">This claim link is broken or incomplete. Scan the card again.</p>
          <a className="btn btn-green wide" href="/">Open Instant Wallet</a>
        </div>
      </div>
    );

  const usdcTotal = (onChain ?? []).reduce((t, c) => t + c.usdc, 0n);
  const ethTotal = (onChain ?? []).reduce((t, c) => t + c.eth, 0n);
  const natives = (onChain ?? []).filter(c => c.eth > 0n); // ETH, xDAI, POL… one line each
  const nativeValue = (chainId: number, wei: bigint) => Number(formatUnits(wei, 18)) * (nativeUsd?.[chainId] ?? 0);
  // xdai.io: a token on a network where the old key has no coin for gas can't move yet (rare: Burner keys kept xDAI)
  const stuck = (burner || xdai) && onChain ? tokens.filter(t => !onChain.find(c => c.chainId === t.chainId)?.eth) : [];
  const movable = tokens.filter(t => !stuck.includes(t));
  const nftsStuck = onChain ? nfts.filter(n => !onChain.find(c => c.chainId === n.chainId)?.eth) : [];
  const nftsMovable = nfts.filter(n => !nftsStuck.includes(n));
  const safesStuck = onChain && !onChain.find(c => c.chainId === 100)?.eth ? safes : []; // the old key pays the Safe's gas in xDAI
  const safesMovable = safes.filter(x => !safesStuck.includes(x));
  const uniStuck = !!uni && !!onChain && !onChain.find(c => c.chainId === 1)?.eth; // the claim and the move need ETH
  const value = Number(formatUnits(usdcTotal, 6)) + natives.reduce((t, c) => t + nativeValue(c.chainId, c.eth), 0) + movable.reduce((t, a) => t + (a.usd ?? 0), 0);
  const empty = onChain !== null && usdcTotal === 0n && ethTotal === 0n && tokens.length === 0 && nfts.length === 0 && safes.length === 0 && !uni;

  /** `make`: xdai.io's one button: no wallet on this phone yet, so the passkey is made first, then the sweep runs.
   *  `ready`: the wallet the welcome just made or signed in to: the claim starts by itself, no second tap. */
  async function claim(make = false, ready?: SafeAccount) {
    if (!key || !onChain) return;
    setBusy(true);
    setError(null);
    try {
      let account = ready ?? acct;
      if (!account && make) {
        const pk = await createPasskey("Instant Wallet");
        account = accountFor(pk.credentialId, pk.qx, pk.qy);
        saveAccount(account);
        setAccount(account);
      }
      if (!account) return;
      setSweeping(true);
      let got = 0; // what arrived, after fees
      for (const t of movable) {
        // first: the card's ETH pays for these, the rest is swept after. An old Burner key moves what it can.
        if (burner || xdai) {
          if (await claimToken(key, t, account.address).then(() => true, () => false)) got += t.usd ?? 0;
          continue;
        }
        await claimToken(key, t, account.address);
        got += t.usd ?? 0;
      }
      if (nftsMovable.length) await claimNfts(key, nftsMovable, account.address); // before the coin: it pays their gas
      for (const x of safesMovable) got += nativeValue(100, await sweepOldSafe(key, x.address, account.address));
      if (uni && !uniStuck) await claimUni(key, uni, account.address);
      const fresh = movable.length || nftsMovable.length || safesMovable.length || (uni && !uniStuck) ? await read(privateKeyToAccount(key).address) : onChain; // what gas left of the ETH
      const dust: { chainId: number; usdc: bigint }[] = [];
      for (const c of fresh) {
        if (c.usdc > 0n) {
          const moved = await claimUsdc(key, c.chainId, c.usdc, account.address);
          if (moved === 0n) dust.push({ chainId: c.chainId, usdc: c.usdc }); // under the fee: skipped, the rest still moves
          got += Number(formatUnits(moved, 6));
        }
        if (c.eth > 0n) got += nativeValue(c.chainId, await claimEth(key, c.chainId, account.address));
      }
      const all = !fresh.some(c => c.unread); // a network that didn't answer may still hold some: the key stays where it is
      if (all && burner && !stuck.length && !nftsStuck.length && !safesStuck.length && !uniStuck) retireBurnerKey(key); // still holding stuck tokens: the move screen comes back
      else if (all)
        try {
          sessionStorage.removeItem(STORE);
        } catch {}
      setLeft(dust);
      setDone(got);
    } catch (e: any) {
      setError(friendly(e));
    } finally {
      setBusy(false);
      setSweeping(false);
    }
  }

  const upgrade = (burner || xdai) && done === null && (!empty || busy); // mid-sweep the balance drains: stay put
  // what's on it, coin by coin; one dollar coin alone (5.00 xDAI under $5.00) says nothing new, so it's left off
  const parts = [
    usdcTotal > 0n && `${formatUnits(usdcTotal, 6)} USDC`,
    ...movable.map(t => `${fmtAmount(t.formatted)} ${t.symbol}`),
    ...natives.map(c => `${Number(formatUnits(c.eth, 18)).toFixed(c.chainId === 100 ? 2 : 6)} ${nativeSymbol(c.chainId)}`),
  ].filter(Boolean) as string[];
  const rows: { k: string; amount: string; symbol: string; chain: number; note?: string; usd?: number }[] = [
    ...(onChain ?? []).flatMap(c => [
      ...(c.eth > 0n ? [{ k: `n${c.chainId}`, amount: Number(formatUnits(c.eth, 18)).toFixed(c.chainId === 100 ? 2 : 6), symbol: nativeSymbol(c.chainId), chain: c.chainId, usd: nativeUsd?.[c.chainId] ? nativeValue(c.chainId, c.eth) : undefined }] : []),
      ...(c.usdc > 0n ? [{ k: `u${c.chainId}`, amount: formatUnits(c.usdc, 6), symbol: "USDC", usd: Number(formatUnits(c.usdc, 6)), chain: c.chainId }] : []),
    ]),
    ...movable.map(t => ({ k: `${t.chainId}:${t.asset}`, amount: t.formatted, symbol: t.symbol, chain: t.chainId, usd: t.usd ?? undefined })),
    ...(uni && !uniStuck ? [{ k: "uni", amount: Number(formatUnits(BigInt(uni.amount), 18)).toFixed(0), symbol: "UNI (airdrop)", chain: 1 }] : []),
    ...safesMovable.map(x => ({ k: `safe${x.address}`, amount: Number(formatUnits(x.wei, 18)).toFixed(2), symbol: "xDAI", chain: 100, note: "old Safe", usd: nativeUsd?.[100] ? nativeValue(100, x.wei) : undefined })),
    ...[...new Set(nftsMovable.map(n => n.chainId))].map(id => {
      const k = nftsMovable.filter(n => n.chainId === id).length;
      return { k: `nft${id}`, amount: String(k), symbol: `NFT${k === 1 ? "" : "s"}`, chain: id };
    }),
  ];
  const onlyDollars = movable.length === 0 && natives.every(c => c.chainId === 100) && (usdcTotal === 0n || natives.length === 0);
  const header = (
    <div className="stack center">
      {upgrade ? (
        <div className="stack center" style={{ gap: 10, marginBottom: 8 }}>
          <img src="/brand/xdai/burner.png" alt="Burner Wallet" style={{ height: 72, margin: "0 auto" }} />
          <h2 style={{ fontSize: 26, lineHeight: 1.25, display: "grid", gap: 18 }}>
            <span>Burner Wallet</span>
            <span style={{ fontWeight: 500, color: "var(--muted)" }}>has become</span>
            <span>Instant Wallet</span>
          </h2>
          <img src="/brand/xdai/logo.png" alt="Instant Wallet" style={{ width: 130, margin: "0 auto" }} />
        </div>
      ) : (
        account && <img className="mark" src="/mark.png" alt="" style={{ width: 96, margin: "0 auto" }} />
      )}
      {/* an old xdai.io card is the person's own old wallet, not a gift: no "Someone sent you" */}
      {upgrade ? (
        // xdai.io: what gets swept, coin by coin, instead of one dollar total
        <div className="recess stack" style={{ gap: 6, textAlign: "left" }}>
          {onChain === null ? (
            <span className="loading-bar" style={{ width: "100%" }} />
          ) : (
            rows.map(r => (
              <div key={r.k} className="row" style={{ justifyContent: "space-between" }}>
                <Money amount={r.amount} symbol={r.symbol} usd={r.usd} get size={16} />
                <span className="fine">{r.note ? `${r.note} · ` : ""}<Net chainId={r.chain} /></span>
              </div>
            ))
          )}
        </div>
      ) : (
        <>
          <div className="fine">{done !== null ? "It's in your wallet" : empty ? "This card" : burner ? "Your old Burner Wallet has" : "Someone sent you"}</div>
          <div className="big" style={{ fontSize: 56, fontWeight: 700 }}>
            {done !== null ? <Money dollars={done} get size={56} /> : onChain === null || (ethTotal > 0n && !nativeUsd) ? "…" : empty ? usd(value) : <Money dollars={value} get size={56} />}
          </div>
          {done === null && !empty && onChain && (parts.length > 1 || !onlyDollars) && <div className="fine">{parts.join(" + ")}</div>}
        </>
      )}
      {done === null && (stuck.length + nftsStuck.length + safesStuck.length > 0 || uniStuck) && key && (
        <Stuck stuck={stuck} nfts={nftsStuck} safes={safesStuck} uni={uniStuck ? uni : null} address={privateKeyToAccount(key).address} />
      )}
    </div>
  );

  if (done !== null)
    return (
      <div className="app">
        <div className="welcome">
          {header}
          {left.map(x => (
            <p key={x.chainId} className="fine center">
              {formatUnits(x.usdc, 6)} USDC on <Net chainId={x.chainId} /> stayed on the card: less than the network fee.
            </p>
          ))}
          {burner ? (
            <button className="btn btn-green wide" onClick={burner.onDone}>Open my wallet</button>
          ) : (
            <a className="btn btn-green wide" href="/">Open my wallet</a>
          )}
        </div>
      </div>
    );

  if (empty && burner && !busy) return null; // on its way to the wallet (above), or the token list is still loading
  if (empty && !busy)
    return (
      <div className="app">
        <div className="welcome">
          {header}
          {onChain!.some(c => c.unread) ? <p>Couldn&apos;t check every network. Still trying.</p> : <p>Nothing on it: it was claimed already, or it hasn&apos;t been filled yet.</p>}
          <a className="btn btn-green wide" href="/">Open Instant Wallet</a>
        </div>
      </div>
    );

  // xdai.io: one button. A wallet already on this phone gets it; none yet, the button makes one (Face ID) and sweeps.
  if (upgrade)
    return (
      <div className="app">
        <div className="welcome" style={{ minHeight: 0, paddingTop: 12 }}>
          {header}
          <button className="btn btn-green wide" onClick={() => claim(true)} disabled={busy || !onChain}>
            {busy ? "Sweeping…" : "Sweep to Instant Wallet"}
          </button>
          {sweeping && <TimedBar ms={15_000 + 2_000 * nftsMovable.length} />}
          {error && <ErrorLine text={error} />}
          {burner && !busy && (
            <button className="nfts-link" onClick={burner.onDone}>
              Not now
            </button>
          )}
          <p className="fine center" style={{ marginTop: 24 }}>long live the burner wallet</p>
        </div>
      </div>
    );

  // no wallet on this phone yet: make one first (the claim goes to its address, which exists before it's deployed)
  if (!account)
    return (
      <>
        <div className="app" style={{ paddingBottom: 0 }}>{header}</div>
        <SafeWelcome
          onReady={a => {
            saveAccount(a);
            setAccount(a);
            claim(false, a);
          }}
        />
        {burner && (
          <div className="app" style={{ paddingTop: 0 }}>
            <button className="nfts-link" onClick={burner.onDone}>
              Not now
            </button>
          </div>
        )}
      </>
    );

  return (
    <div className="app">
      <div className="welcome">
        {header}
        <button className="btn btn-green wide" onClick={() => claim()} disabled={busy || !onChain}>
          {busy ? (burner ? "Moving…" : "Claiming…") : burner ? "Move it to my wallet" : "Claim it"}
        </button>
        {sweeping && <TimedBar ms={(onChain?.some(c => c.chainId === 1 && (c.usdc > 0n || c.eth > 0n)) ? 30_000 : 8_000) + 4_000 * movable.length} />}
        {error && <ErrorLine text={error} />}
        <p className="fine center">Goes to your Instant Wallet. A few cents of it pays the network fee.</p>
        {burner && !busy && (
          <button className="nfts-link" onClick={burner.onDone}>
            Not now
          </button>
        )}
      </div>
    </div>
  );
}

/** Tokens an old key can't move: no coin on that network to pay gas. Says how much to send in first (about 2× the gas). */
function Stuck({ stuck, nfts, safes, uni, address }: { stuck: Asset[]; nfts: Nft[]; safes: OldSafe[]; uni: UniClaim | null; address: Address }) {
  const ids = [...new Set([...stuck, ...nfts, ...safes.map(() => ({ chainId: 100 })), ...(uni ? [{ chainId: 1 }] : [])].map(t => t.chainId))];
  const count = (id: number) => [...stuck, ...nfts].filter(t => t.chainId === id).length + (id === 100 ? safes.length : 0) + (id === 1 && uni ? 2 : 0);
  const [gas, setGas] = useState<Record<number, bigint>>({});
  useEffect(() => {
    for (const id of ids)
      publicClient(id)
        .getGasPrice()
        .then(p => {
          const need = p * 70_000n * 2n * BigInt(count(id));
          setGas(g => ({ ...g, [id]: need > 2n * ETH_DUST ? need : 2n * ETH_DUST })); // under the dust line it reads as empty
        })
        .catch(() => {});
  }, [ids.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const what = (id: number) => {
    const k = nfts.filter(n => n.chainId === id).length;
    const inSafes = id === 100 ? safes.reduce((t, x) => t + x.wei, 0n) : 0n;
    return [
      ...stuck.filter(t => t.chainId === id).map(t => `${fmtAmount(t.formatted)} ${t.symbol}`),
      k && `${k} NFT${k === 1 ? "" : "s"}`,
      inSafes > 0n && `${Number(formatUnits(inSafes, 18)).toFixed(2)} xDAI in your old Safe`,
      id === 1 && uni && `${Number(formatUnits(BigInt(uni.amount), 18)).toFixed(0)} UNI airdrop, unclaimed`,
    ]
      .filter(Boolean)
      .join(" + ");
  };
  return (
    <div className="recess stack" style={{ gap: 8, textAlign: "left" }}>
      {ids.map(id => (
        <p key={id} className="fine">
          Also here: {what(id)} on {CHAINS.find(c => c.id === id)?.name}. To move {count(id) > 1 ? "them" : "it"} too, first send{" "}
          {gas[id] ? `about ${parseFloat(Number(formatUnits(gas[id], 18)).toPrecision(2))}` : "a little"} {nativeSymbol(id)} for gas to:
        </p>
      ))}
      <Who plain address={address} />
      <CopyAddress address={address} />
      <p className="fine">Then reload this page.</p>
    </div>
  );
}
