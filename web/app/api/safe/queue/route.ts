import { NextRequest, NextResponse } from "next/server";
import {
  type Hex,
  createPublicClient,
  getAddress,
  http,
  isAddress,
  isHex,
  parseAbi,
  recoverAddress,
  recoverMessageAddress,
  recoverTypedDataAddress,
  hashTypedData,
  slice,
} from "viem";
import { upstreamRpc } from "@/lib/rpcServer";
import { tooMany } from "@/lib/limit";
import { drop, stash, unstash, unstashAll, withLock } from "@/lib/safe/relayGuard";

export const dynamic = "force-dynamic";

/**
 * A Safe transaction queue any Safe UI can share (wedgie.dev/safe first), so a slow or down Safe Transaction Service
 * doesn't stop a multisig. Any Safe tx, many per Safe; every signature is checked on chain before it's kept.
 *   POST   { chainId, safe, tx, sigs: [{ owner, signature }], origin? } → merged into the Safe's queue
 *   GET    ?chainId&safe                                                 → { txs } still ahead of the Safe's nonce
 *   DELETE { chainId, safe, hash, nonce, signature }                    → that one dropped, no transaction on chain;
 *          signature: any owner's EIP-712 DeleteRequest, the same one Safe's Queue Service takes (this hour or the last), or
 *          with the old service's name in it (what a wedgie signs):
 *          a wallet's 65 bytes, or a contract owner's (a wedgie) in Safe's v = 0 form, checked with its isValidSignature.
 *          Its hash goes on the Safe's dropped list (GET's `dropped`) so pages hide Safe's service's copy too, till
 *          the Safe's nonce passes it. It can still run: only another tx at its nonce stops it.
 * A signature here is one owner's Safe signature: 65 bytes (ECDSA / eth_sign), or a contract signature (v = 0)
 * with its data right after (s = 65), the way Safe's API takes one.
 */
const TTL = 30 * 24 * 3600;
const MAX = 30;
const key = (chainId: number, safe: string) => `queue:${chainId}:${safe.toLowerCase()}`;
const dkey = (chainId: number, safe: string) => `dropped:${chainId}:${safe.toLowerCase()}`;
const lockKey = (chainId: number, safe: string) => `lock:queue:${chainId}:${safe.toLowerCase()}`;
type Dropped = Record<string, string>;     // safeTxHash → its nonce
const ORIGINS = ["https://wedgie.dev", "https://www.wedgie.dev", "https://instantwallet.io", "http://localhost:5173", "http://localhost:4173"];
const ZERO = "0x0000000000000000000000000000000000000000";
const safeAbi = parseAbi([
  "function nonce() view returns (uint256)",
  "function isOwner(address owner) view returns (bool)",
  "function isValidSignature(bytes32 message, bytes signature) view returns (bytes4)",
  "function checkNSignatures(bytes32 dataHash, bytes data, bytes signatures, uint256 requiredSignatures) view",
  "function encodeTransactionData(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes)",
  "function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)",
]);

type Tx = { to: string; value: string; data: Hex; operation: number; safeTxGas: string; baseGas: string; gasPrice: string; gasToken: string; refundReceiver: string; nonce: string };
type Entry = { tx: Tx; hash: Hex; sigs: { owner: string; signature: Hex }[]; origin?: string; at: number };
type Queue = Record<string, Entry>;

function client(chainId: number) {
  const url = upstreamRpc(chainId);
  if (!url) throw new Error("chain not enabled");
  return createPublicClient({ transport: http(url) });
}

const cors = (req: NextRequest) => {
  const o = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : ORIGINS[0],
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    Vary: "Origin",
  };
};
const out = (req: NextRequest, v: unknown, status = 200) => NextResponse.json(v, { status, headers: cors(req) });

export function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: cors(req) });
}

/** Drop what the Safe's nonce has passed; null once nothing is left. */
function live(q: Queue, nonce: bigint): Queue {
  return Object.fromEntries(Object.entries(q).filter(([, e]) => BigInt(e.tx.nonce) >= nonce));
}

export async function GET(req: NextRequest) {
  try {
    if (await tooMany(req, "queue-get", 1200, 3600)) throw new Error("Too many. Try again later.");
    const chainId = Number(req.nextUrl.searchParams.get("chainId"));
    const safe = req.nextUrl.searchParams.get("safe") || "";
    if (!isAddress(safe)) throw new Error("safe?");
    const [q, dq] = (await unstashAll([key(chainId, safe), dkey(chainId, safe)])) as [Queue | null, Dropped | null]; // one request: Home asks this for every network, again and again
    if (!q && !dq) return out(req, { txs: [], dropped: [] });
    const n = await client(chainId).readContract({ address: getAddress(safe), abi: safeAbi, functionName: "nonce" });
    const left = live(q || {}, n);
    const txs = Object.values(left).sort((a, b) => Number(BigInt(a.tx.nonce) - BigInt(b.tx.nonce)) || a.at - b.at);
    const dropped = Object.entries(dq || {}).filter(([, nn]) => BigInt(nn) >= n).map(([h]) => h);
    // nothing left in them: gone, read again under the lock (someone may have shared one since)
    if ((q && !Object.keys(left).length) || (dq && !dropped.length))
      await withLock(lockKey(chainId, safe), async () => {
        const [q2, dq2] = (await unstashAll([key(chainId, safe), dkey(chainId, safe)])) as [Queue | null, Dropped | null];
        if (q2 && !Object.keys(live(q2, n)).length) await drop(key(chainId, safe));
        if (dq2 && !Object.values(dq2).some(nn => BigInt(nn) >= n)) await drop(dkey(chainId, safe));
      }, 1000).catch(() => {});
    return out(req, { txs, dropped });
  } catch (e: any) {
    return out(req, { error: e?.shortMessage || e?.message || String(e) }, 400);
  }
}

/** Who signed: the owner in r for a contract signature (v = 0), else the key that signed the hash. */
async function signerOf(hash: Hex, sig: Hex): Promise<string> {
  const v = Number(BigInt(slice(sig, 64, 65)));
  if (v === 0 || v === 1) return getAddress(slice(sig, 12, 32)); // 1: that owner approved the hash on chain (checkNSignatures looks)
  if (v > 30) return recoverMessageAddress({ message: { raw: hash }, signature: (slice(sig, 0, 64) + (v - 4).toString(16)) as Hex });
  if (v === 27 || v === 28) return recoverAddress({ hash, signature: sig });
  throw new Error("that kind of signature isn't kept here");
}

export async function POST(req: NextRequest) {
  try {
    const raw = await req.text();
    if (raw.length > 200_000) throw new Error("too big");
    // before any chain read: each kept entry can be ~200 KB, and `safe` can be any contract that says yes
    if (await tooMany(req, "queue", 120, 3600)) throw new Error("Too many. Try again later.");
    const b = JSON.parse(raw);
    const chainId = Number(b.chainId);
    if (!isAddress(b.safe)) throw new Error("safe?");
    const safe = getAddress(b.safe);
    const t = b.tx || {};
    const addr = (a: unknown) => (typeof a === "string" && isAddress(a) ? getAddress(a) : ZERO);
    if (!isAddress(t.to) || !isHex(t.data) || ![0, 1].includes(Number(t.operation))) throw new Error("tx?");
    const big = (v: unknown) => BigInt(String(v ?? 0));
    const args = [getAddress(t.to), big(t.value), t.data as Hex, Number(t.operation), big(t.safeTxGas), big(t.baseGas), big(t.gasPrice), addr(t.gasToken), addr(t.refundReceiver), big(t.nonce)] as const;
    const pc = client(chainId);
    const [n, hash, data] = await Promise.all([
      pc.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      pc.readContract({ address: safe, abi: safeAbi, functionName: "getTransactionHash", args }),
      pc.readContract({ address: safe, abi: safeAbi, functionName: "encodeTransactionData", args }),
    ]);
    if (args[9] < n) throw new Error("that nonce is already used");
    const tx: Tx = { to: args[0], value: String(args[1]), data: args[2], operation: args[3], safeTxGas: String(args[4]), baseGas: String(args[5]),
      gasPrice: String(args[6]), gasToken: args[7], refundReceiver: args[8], nonce: String(args[9]) };
    const given: { owner: string; signature: Hex }[] = [];
    let refused: unknown;
    for (const s of Array.isArray(b.sigs) ? b.sigs.slice(0, 10) : []) {
      try {
        if (!isHex(s?.signature) || (s.signature.length - 2) / 2 < 65) throw new Error("sig?");
        const owner = await signerOf(hash, s.signature);
        // a real owner's signature of exactly this transaction, or it isn't kept
        await pc.readContract({ address: safe, abi: safeAbi, functionName: "checkNSignatures", args: [hash, data, s.signature, 1n] }).catch(() => {
          throw new Error(`the signature from ${owner} doesn't check out`);
        });
        given.push({ owner, signature: s.signature });
      } catch (e) {
        refused ??= e; // one that isn't good (a signer since removed) doesn't keep the good ones out
      }
    }
    if (!given.length) throw refused ?? new Error("sigs?");
    // read, add, write as one step: two owners signing at the same moment must both be kept
    const count = await withLock(lockKey(chainId, safe), async () => {
      const q = live((await unstash<Queue>(key(chainId, safe))) || {}, n);
      const h = hash.toLowerCase();
      const e: Entry = q[h] || { tx, hash, sigs: [], origin: typeof b.origin === "string" ? b.origin.slice(0, 100) : undefined, at: Date.now() };
      e.sigs = [...e.sigs.filter((x) => !given.some((s) => x.owner.toLowerCase() === s.owner.toLowerCase())), ...given]; // signed again: the new one, just checked
      q[h] = e;
      if (Object.keys(q).length > MAX) throw new Error("this Safe's queue is full");
      await stash(key(chainId, safe), q, TTL);
      return e.sigs.length;
    });
    return out(req, { ok: true, hash, sigs: count });
  } catch (e: any) {
    return out(req, { error: e?.shortMessage || e?.message || String(e) }, 400);
  }
}

/** Safe's delete message: one wallet signature removes a queued tx there and here. Its Queue Service has its own name in
 * it; the old Transaction Service's is what a wedgie's app and our passkey sign (Safe takes neither's delete). */
const NAMES = ["Safe Queue Service", "Safe Transaction Service"];
const deleteRequest = (name: string, chainId: number, safe: Hex, hash: Hex, totp: bigint) => ({
  domain: { name, version: "1.0", chainId, verifyingContract: safe },
  types: { DeleteRequest: [{ name: "safeTxHash", type: "bytes32" }, { name: "totp", type: "uint256" }] },
  primaryType: "DeleteRequest" as const,
  message: { safeTxHash: hash, totp },
});

export async function DELETE(req: NextRequest) {
  try {
    if (await tooMany(req, "queue-del", 120, 3600)) throw new Error("Too many. Try again later."); // RPC reads before the check (audit 11-13, IW-6)
    const b = JSON.parse((await req.text()).slice(0, 8000));
    const chainId = Number(b.chainId);
    if (!isAddress(b.safe)) throw new Error("safe?");
    if (!isHex(b.hash) || b.hash.length !== 66 || !isHex(b.signature) || b.signature.length < 132) throw new Error("hash or signature?");
    const safe = getAddress(b.safe), hash = b.hash.toLowerCase() as Hex, now = BigInt(Math.floor(Date.now() / 3600_000));
    const pc = client(chainId);
    const sig = b.signature as Hex, contract = Number(BigInt(slice(sig, 64, 65))) === 0;
    let ok = false;
    for (const [name, totp] of NAMES.flatMap(n => [[n, now], [n, now - 1n]] as const)) {
      if (contract) {         // a contract owner (a wedgie's signer): r = the owner, s = where its signature data starts
        const owner = getAddress(slice(sig, 12, 32)), at = Number(BigInt(slice(sig, 32, 64)));
        const len = Number(BigInt(slice(sig, at, at + 32))), data = slice(sig, at + 32, at + 32 + len);
        const msg = hashTypedData(deleteRequest(name, chainId, safe, hash, totp));
        const [own, magic] = await Promise.all([
          pc.readContract({ address: safe, abi: safeAbi, functionName: "isOwner", args: [owner] }),
          pc.readContract({ address: owner, abi: safeAbi, functionName: "isValidSignature", args: [msg, data] }).catch(() => "0x"),
        ]);
        if (own && magic === "0x1626ba7e") { ok = true; break; }
      } else {
        const who = await recoverTypedDataAddress({ ...deleteRequest(name, chainId, safe, hash, totp), signature: slice(sig, 0, 65) }).catch(() => null);
        if (who && (await pc.readContract({ address: safe, abi: safeAbi, functionName: "isOwner", args: [who] }))) { ok = true; break; }
      }
    }
    if (!ok) throw new Error("not signed by an owner of this Safe");
    const had = await withLock(lockKey(chainId, safe), async () => {
      const [q, dq] = await Promise.all([unstash<Queue>(key(chainId, safe)), unstash<Dropped>(dkey(chainId, safe))]);
      const had = !!q?.[hash];
      const nonce = had ? q![hash].tx.nonce : String(BigInt(b.nonce ?? 0));
      if (q && had) {
        delete q[hash];
        if (Object.keys(q).length) await stash(key(chainId, safe), q, TTL);
        else await drop(key(chainId, safe));
      }
      const d = { ...(dq || {}), [hash]: nonce };
      if (Object.keys(d).length > 100) throw new Error("this Safe's dropped list is full");
      await stash(dkey(chainId, safe), d, TTL);
      return had;
    });
    return out(req, { ok: true, removed: had });
  } catch (e: any) {
    return out(req, { error: e?.shortMessage || e?.message || String(e) }, 400);
  }
}
