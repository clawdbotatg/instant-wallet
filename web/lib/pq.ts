/**
 * The staging site (docs/PQ.md): pq.instantwallet.io, and a copy on your own computer at local.pq.instantwallet.io.
 * It is instantwallet.io's code plus what comes next: a wallet can be upgraded to a post-quantum signer
 * (lib/safe/pq/upgrade.ts). EXPERIMENTAL, UNAUDITED. It uses instantwallet.io's passkeys
 * (passkeyDomain), so a real wallet opens there. Everywhere else this is false and nothing changes.
 */
export const isPQHost = (host: string) => /^(local\.)?pq\./.test(host.split(":")[0]);
export const isPQ = () => process.env.NEXT_PUBLIC_PQ === "1" || (typeof window !== "undefined" && isPQHost(window.location.hostname));

/** What a relayed send has to do with the post-quantum key: "1" a send from a network where the wallet was upgraded
 * (a 5,646-byte second signature, ~0.5M more gas), "up" the upgrade itself (the key's contracts go out, and the new
 * signer is checked once). "" none. Only the post-quantum site's relay takes them. */
export type PQMode = "" | "1" | "up";
export const pqMode = (v: unknown): PQMode => (isPQ() && (v === "1" || v === "up") ? v : "");

/** One way to say it everywhere. */
export const NO_PRF = "This passkey can't make a post-quantum key. Try another browser or password manager.";

/** Gas the second signature adds to a send: 403K measured for a whole upgraded send on a Base fork against a plain
 * one's 200K (tools/pq-upgrade-e2e.mjs; the check alone is 83K), with its 6.2 KB of signature. */
export const PQ_GAS = 300_000n;
/** Gas the upgrade adds on top of a wallet change ("setup"): the helper, the key's LeanKey, BothSigner, the swap
 * and the new owner's first check were 1.26M in all on a Base fork, under a wallet change's usual 1.4M. A margin. */
export const PQ_DEPLOY_GAS = 200_000n;
/** The shared verifier, on a network where no one has put the newest build out yet: the first wallet to upgrade or
 * update there puts it out too, 11.6 KB of code, 2.5M gas measured. The relay asks the network (relayCore.ts
 * verifierOut). */
export const PQ_VERIFIER_GAS = 2_900_000n;
/** The gas a post-quantum send adds, for the fee and the relay's limit. `verifierOut`: the newest verifier is
 * already on that network. */
export const pqGas = (mode: PQMode, verifierOut = true) => (!mode ? 0n : PQ_GAS + (mode === "up" ? PQ_DEPLOY_GAS + (verifierOut ? 0n : PQ_VERIFIER_GAS) : 0n));
/** The bytes it adds (an OP-stack network charges Ethereum's price for each). */
export const pqBytes = (mode: PQMode, verifierOut = true) => (!mode ? 0 : 6_300 + (mode === "up" ? 4_700 + (verifierOut ? 0 : 11_700) : 0));
