/**
 * The staging site (docs/PQ.md): pq.instantwallet.io, and a copy on your own computer at local.pq.instantwallet.io.
 * It is instantwallet.io's code plus what comes next: a wallet can be upgraded to a post-quantum signer
 * (lib/safe/pq/upgrade.ts). EXPERIMENTAL, UNAUDITED. It uses instantwallet.io's passkeys
 * (passkeyDomain), so a real wallet opens there. Everywhere else this is false and nothing changes.
 */
export const isPQHost = (host: string) => /^(local\.)?pq\./.test(host.split(":")[0]);
export const isPQ = () => process.env.NEXT_PUBLIC_PQ === "1" || (typeof window !== "undefined" && isPQHost(window.location.hostname));

/** What a relayed send has to do with post-quantum keys: "1" to "4", how many post-quantum signatures it carries (each
 * 5,646 bytes and ~0.3M more gas: the passkey's on a network where the wallet was upgraded, a post-quantum wedgie's);
 * "up", a key's contracts go out too (the upgrade, a post-quantum wedgie added) with one such signature; "up2"…:
 * with more. "" none. Only the post-quantum site's relay takes them. */
export type PQMode = "" | "1" | "2" | "3" | "4" | "up" | "up2" | "up3" | "up4";
const MODE = /^(up)?([1-4])?$/;
export const pqMode = (v: unknown): PQMode => (isPQ() && typeof v === "string" && v !== "up1" && MODE.test(v) ? (v as PQMode) : "");
/** The mode for `sigs` post-quantum signatures, `up`: with a key's contracts going out. */
export const pqModeOf = (sigs: number, up = false): PQMode => {
  const n = Math.min(Math.max(Math.floor(sigs), 0), 4);
  return (up ? (n > 1 ? `up${n}` : "up") : n ? `${n}` : "") as PQMode;
};
const modeUp = (m: PQMode) => m.startsWith("up");
const modeSigs = (m: PQMode) => (!m ? 0 : Number(m.replace("up", "")) || 1);

/** How many post-quantum signatures the open wallet's sends carry on each network, as last read (state.ts readChain
 * says; send.ts getQuote asks): a fee shown before anything is prepared is then the fee that is signed. */
const noted = new Map<string, number>();
export const notePQSigs = (chainId: number, safe: string, n: number) => void noted.set(`${chainId}:${safe.toLowerCase()}`, n);
export const pqSigsNoted = (chainId: number, safe?: string): number | undefined => (safe ? noted.get(`${chainId}:${safe.toLowerCase()}`) : undefined);

/** One way to say it everywhere. */
export const NO_PRF = "This passkey can't make a post-quantum key. Try another browser or password manager.";

/** Gas the second signature adds to a send: 403K measured for a whole upgraded send on a Base fork against a plain
 * one's 200K (tools/pq-upgrade-e2e.mjs; the check alone is 83K), with its 6.2 KB of signature. */
export const PQ_GAS = 300_000n;
/** Gas the upgrade adds on top of a wallet change ("setup"): the helper, the key's LeanKey, BothSigner, the swap
 * and the new owner's first check were 1.26M in all on a Base fork, under a wallet change's usual 1.4M. A margin. */
export const PQ_DEPLOY_GAS = 200_000n;
/** The shared verifier: 11.6 KB of code, 2.5M gas measured. We put each build on every network before the app
 * offers it (tools/pq-out-check.mts). Should one ever be missing, the relay puts it out in the same transaction and
 * pays for it: this is in the relay's gas limit (route.ts) and never in a fee (relayCore.ts quote). */
export const PQ_VERIFIER_GAS = 2_900_000n;
/** The gas a post-quantum send adds. For a fee: as it is. For the relay's own limit: with `verifierOut`, whether the
 * newest verifier is already on that network. */
export const pqGas = (mode: PQMode, verifierOut = true) => (!mode ? 0n : PQ_GAS * BigInt(modeSigs(mode)) + (modeUp(mode) ? PQ_DEPLOY_GAS + (verifierOut ? 0n : PQ_VERIFIER_GAS) : 0n));
/** The bytes it adds (an OP-stack network charges Ethereum's price for each). */
export const pqBytes = (mode: PQMode, verifierOut = true) => (!mode ? 0 : 6_300 * modeSigs(mode) + (modeUp(mode) ? 4_700 + (verifierOut ? 0 : 11_700) : 0));
/** An upgrade or a new key's contracts: the relay may have to put the verifier out too. */
export const pqUp = modeUp;
