import { tooMany } from "@/lib/limit";
import { NextRequest, NextResponse } from "next/server";
import { Capped } from "@/lib/capped";
import { type Address, getAddress, isAddress } from "viem";
import { CHAINS } from "@/lib/chains";
import { alchemyNetwork } from "@/lib/rpcServer";
import type { Nft } from "@/lib/types";
import { indexerChains } from "@/lib/indexer";
import { noExternal } from "@/lib/noext";

export const dynamic = "force-dynamic";

const CACHE_MS = 60_000;
const cache = new Capped<string, { at: number; v: Nft[] }>(2_000);

/**
 * `GET /api/nfts?address=0x…` — the NFTs a wallet holds on every enabled chain (Alchemy NFT API, first page per
 * chain). Alchemy's spam and airdrop flags drop only a little, so `spammy` does the rest; anything without an
 * image is dropped too. HyperEVM has no NFT API yet and comes back empty.
 * `&all=1` (xdai.io's sweep of an old Burner key): also the Burner's own badges, which Alchemy files as airdrops and
 * which often have no image. Everything else passes the same checks as always.
 */
export async function GET(req: NextRequest) {
  if (await tooMany(req, "nfts", 300, 3600)) return Response.json({ error: "Too many. Wait a bit." }, { status: 429 }); // paid reads, per IP (audit 11-13, IW-6)
  const a = req.nextUrl.searchParams.get("address");
  if (!a || !isAddress(a)) return NextResponse.json({ error: "address required" }, { status: 400 });
  const wallet = getAddress(a);
  const all = req.nextUrl.searchParams.get("all") === "1";
  const ck = `${wallet}:${all}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < CACHE_MS) return NextResponse.json({ nfts: hit.v });
  // slow or failed: null, never "holds none". The page keeps its last rows for those, and nothing is cached
  const slow = () => new Promise<null>(r => setTimeout(() => r(null), 8_000));
  // the local copy with your indexer: its networks from it only, never Alchemy (your address stays home). The first
  // look at a wallet takes a while (its whole history read): `indexing` says how far, 0 to 1, and the page shows a bar.
  // Other networks: Alchemy (no node of yours there)
  const ix = all ? new Set<number>() : await indexerChains();
  let indexing: number | null = null;
  const one = async (chainId: number): Promise<Nft[]> => {
    if (!ix.has(chainId)) return chainNfts(chainId, wallet, all);
    const r = await indexerNfts(chainId, wallet);
    if (r.nfts) return r.nfts;
    indexing = Math.min(indexing ?? 1, r.progress);
    return [];
  };
  const shut = noExternal(); // Settings → No external traffic: only the networks you have a node for
  const asked = CHAINS.filter(c => !shut || shut.nodes[c.id]);
  const perChain = await Promise.all(asked.map(c => Promise.race([one(c.id).catch(() => null), slow()])));
  const nfts = perChain.flatMap(x => x ?? []);
  const late = asked.filter((_, i) => perChain[i] === null).map(c => c.id);
  if (indexing !== null) return NextResponse.json({ nfts, indexing, late });
  if (late.length) return NextResponse.json({ nfts, late });
  cache.set(ck, { at: Date.now(), v: nfts });
  return NextResponse.json({ nfts });
}

/** A wallet's NFTs on one network from your own indexer (clawdbotatg/iw-indexer, the local copy only): until it has
 * read the wallet's whole history, how far along it is. It drops airdrops and NFTs with no image; the same bait words. */
async function indexerNfts(chainId: number, wallet: Address): Promise<{ nfts: Nft[] | null; progress: number }> {
  const j = await fetch(`${process.env.INDEXER_URL}/nfts?address=${wallet}&chain=${chainId}`, { signal: AbortSignal.timeout(6_000), cache: "no-store" }).then(r => r.json());
  if (!j?.complete || !Array.isArray(j.nfts)) return { nfts: null, progress: Number(j?.progress) || 0 };
  return { nfts: (j.nfts as Nft[]).filter(x => !BAIT.test(`${x.name} ${x.collection}`)).map(x => ({ ...x, contract: getAddress(x.contract) })), progress: 1 };
}

/** The old Burner Wallet's badges on Gnosis: never spam, often no image. */
const BURNER_BADGES = "0xcf964c89f509a8c0ac36391c5460df94b91daba5";

async function chainNfts(chainId: number, wallet: Address, all = false): Promise<Nft[]> {
  const key = process.env.ALCHEMY_API_KEY;
  const net = alchemyNetwork(chainId);
  if (!key || !net) return [];
  const q = `owner=${wallet}&pageSize=100&withMetadata=true&excludeFilters[]=SPAM${all ? "" : "&excludeFilters[]=AIRDROPS"}`;
  const j = await fetch(`https://${net}.g.alchemy.com/nft/v3/${key}/getNFTsForOwner?${q}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) }).then(async r => {
    const j = await r.json();
    if (r.status === 400 && /isn't enabled/.test(String(j?.error?.message))) return null; // no NFT API there yet (HyperEVM, Plasma, Sonic)
    if (!r.ok) throw new Error(`nfts ${chainId}: ${r.status}`);
    return j;
  });
  const out: Nft[] = [];
  for (const x of j?.ownedNfts ?? []) {
    const thumb = x.image?.thumbnailUrl || x.image?.cachedUrl;
    const badge = String(x.contract?.address).toLowerCase() === BURNER_BADGES;
    if (!badge && (!thumb || x.contract?.isSpam || spammy(x))) continue;
    const collection = x.contract?.openSeaMetadata?.collectionName || x.contract?.name || "Unknown";
    out.push({
      chainId,
      contract: getAddress(x.contract.address),
      tokenId: String(x.tokenId),
      type: String(x.tokenType ?? ""),
      balance: String(x.balance ?? "1"),
      name: x.name || `${collection} #${x.tokenId}`,
      collection,
      thumb: thumb ?? "",
      image: x.image?.cachedUrl || thumb || "",
    });
  }
  return out;
}

// links, bait words, and the fake letters spam uses to dodge filters (𝗯𝗼𝗹𝗱 math letters, ｆｕｌｌｗｉｄｔｈ, zero-width spaces)
const BAIT =
  /https?:\/\/|www\.|\b[a-z0-9-]+\.(win|io|xyz|com|net|org|app|fun|gift|top|live|site|online|club|vip|pro|cc|me|gg|lol|bet)\b|claim|voucher|reward|airdrop|visit|casino|bonus|deposit|giveaway|exclusive|seed phrase|vault|website|portal|\$\d|[\u{1D400}-\u{1D7FF}\uFF01-\uFF5E\u200B]/iu;

/** Spam Alchemy doesn't flag. A collection OpenSea verified or approved is never spam. */
function spammy(x: any): boolean {
  const o = x.contract?.openSeaMetadata ?? {};
  if (o.safelistRequestStatus === "verified" || o.safelistRequestStatus === "approved") return false;
  // a $0 floor and no supply: a one-off dropped on thousands of wallets
  if (o.floorPrice === 0 && !x.contract?.totalSupply) return true;
  return BAIT.test([x.name, x.description, x.contract?.name, o.collectionName].filter(Boolean).join(" "));
}
