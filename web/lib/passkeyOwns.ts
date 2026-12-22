import { type Address, createPublicClient, http } from "viem";
import { CHAINS } from "./chains";
import { upstreamRpc } from "./rpcServer";
import { abi, safeAddress } from "./safe/core";

/** What one network says of a signer: the wallet isn't there, it is a signer, it is not, or the read failed. */
export type On = "none" | "owner" | "not" | "unknown";

/**
 * Does this signer still speak for the wallet (alerts, drops, names, the onramp)? One rule for every server check.
 *
 * `first`: it is the wallet's first signer (the wallet's address comes from it). Anyone can deploy a wallet's first
 * setup on a network it isn't on yet, and that puts the first signer back there. So a network that lists it proves
 * nothing, and it is out once any network has dropped it (a recovery replaced it). A wallet deployed nowhere is its.
 *
 * Any other signer got in by a change the wallet signed or a recovery. Base decides, as before (audit 11-13,
 * IW-16); off Base, every network the wallet is on must list it (review 12-12: with only Base read, a wallet not on
 * Base went by its first signer for ever).
 *
 * A failed read is never "not deployed": that guess let a replaced passkey back in.
 */
export function decide(first: boolean, on: Record<number, On>): "yes" | "no" | "unknown" {
  const all = Object.values(on);
  if (first) return all.includes("not") ? "no" : all.includes("unknown") ? "unknown" : "yes";
  const base = on[8453] ?? "none";
  if (base !== "none") return base === "owner" ? "yes" : base === "not" ? "no" : "unknown";
  return all.includes("not") ? "no" : all.includes("unknown") ? "unknown" : all.includes("owner") ? "yes" : "no";
}

export async function passkeyOwns(wallet: Address, signer: Address): Promise<"yes" | "no" | "unknown"> {
  const on: Record<number, On> = {};
  await Promise.all(
    CHAINS.map(async c => {
      const url = upstreamRpc(c.id);
      if (!url) return void (on[c.id] = "none");
      const pc = createPublicClient({ transport: http(url) });
      const read = async (): Promise<On> => {
        const code = await pc.getCode({ address: wallet });
        if (!code || code === "0x") return "none";
        const owners = (await pc.readContract({ address: wallet, abi: abi.safe, functionName: "getOwners" })) as Address[];
        return owners.some(o => o.toLowerCase() === signer.toLowerCase()) ? "owner" : "not";
      };
      on[c.id] = await read().catch(() => read().catch(() => "unknown" as On)); // one more try: 14 reads, one slow node
    }),
  );
  return decide(safeAddress(signer).toLowerCase() === wallet.toLowerCase(), on);
}
