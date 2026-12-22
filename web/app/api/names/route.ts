import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, isAddress } from "viem";
import { mainnet } from "viem/chains";
import { primaryName } from "clear-signing-safe-kit";
import { mustRpc } from "@/lib/rpcServer";
import { tooMany } from "@/lib/limit";
import { fullName, labelIn, labelProblem, labelShape, nameChallenge } from "@/lib/names";
import { claimName, nameOwner, namesOf } from "@/lib/namesStore";
import { passkeyOwner } from "@/lib/passkeyAuth";

export const dynamic = "force-dynamic";

/**
 * A wallet's public name, alice.inst.eth (lib/names.ts). Free, first come.
 *   GET  ?name=alice[&address=0x…] → { label, name, free, yours, problem }   as someone types
 *   GET  ?address=0x…              → { name, names }                          the one it shows, and all it holds
 *        &onchain=1 → also { onchain }: the name Ethereum says this address has, null for none, absent when it couldn't be read
 *   POST { label, address, ts, qx, qy, r, s, authenticatorData, clientDataJSON } → { name, names }
 *        Face ID over nameChallenge(address, label, ts), from the wallet's own passkey. Takes a free name, or
 *        switches back to one the wallet already holds. A name never moves to another wallet and is never freed.
 */
const none = { headers: { "Cache-Control": "no-store" } };

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const address = q.get("address") ?? "";
  if (q.has("name")) {
    if (await tooMany(req, "namecheck", 1200, 3600)) return NextResponse.json({ error: "Too many. Try again later." }, { status: 429 });
    const label = labelIn(q.get("name") ?? "");
    if (!label || labelShape(label)) return NextResponse.json({ label, name: fullName(label), free: false, yours: false, problem: labelShape(label) }, none);
    const owner = await nameOwner(label);
    const yours = !!owner && isAddress(address) && owner.toLowerCase() === address.toLowerCase();
    const problem = yours ? null : owner ? "Taken" : labelProblem(label);
    return NextResponse.json({ label, name: fullName(label), free: !owner && !problem, yours, problem }, none);
  }
  if (await tooMany(req, "names-get", 3000, 3600)) return NextResponse.json({ error: "Too many. Try again later." }, { status: 429 });
  if (!isAddress(address)) return NextResponse.json({ error: "name or address required" }, { status: 400 });
  const mine = await namesOf(address);
  const onchain = q.has("onchain") ? await primaryName(createPublicClient({ chain: mainnet, transport: http(mustRpc(1)) }) as any, address).then(n => n ?? null, () => undefined) : undefined;
  return NextResponse.json({ onchain, name: mine ? fullName(mine.n) : null, names: (mine?.all ?? []).map(fullName) }, none);
}

export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => null);
  const label = typeof b?.label === "string" ? b.label : "";
  // the label as signed must be the label as stored: no tidying here
  const problem = labelShape(label); // the held-back lists are checked once we know whose it is (lib/namesStore.ts)
  if (!label || problem) return NextResponse.json({ error: problem || "Name?" }, { status: 400 });
  // a room on one Wi-Fi shares an IP: far above what people do, well under what a name-grabbing script wants
  if (await tooMany(req, "nameclaim", 200, 86400)) return NextResponse.json({ error: "Too many. Try again later." }, { status: 429 });
  const who = await passkeyOwner(req, b, "name", (address, ts) => nameChallenge(address, label, ts));
  if ("error" in who) return NextResponse.json({ error: who.error }, { status: who.status });
  try {
    const r = await claimName(label, who.address);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
    return NextResponse.json({ name: fullName(r.mine.n), names: r.mine.all.map(fullName) }, none);
  } catch {
    return NextResponse.json({ error: "Try again" }, { status: 503 });
  }
}
