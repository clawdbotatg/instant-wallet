/**
 * The post-quantum test site (docs/PQ.md): pq.instantwallet.io, and a copy on your own computer at
 * local.pq.instantwallet.io. EXPERIMENTAL, UNAUDITED. There a wallet's signer needs the passkey AND a leanSPHINCS key
 * (lib/safe/pq/lean.ts). Its passkeys belong to pq.instantwallet.io, so they are never instantwallet.io's wallets.
 * Everywhere else this is false and nothing changes.
 */
export const isPQHost = (host: string) => /^(local\.)?pq\./.test(host.split(":")[0]);
export const isPQ = () => process.env.NEXT_PUBLIC_PQ === "1" || (typeof window !== "undefined" && isPQHost(window.location.hostname));

/** A send the post-quantum site's relay makes carries a 5,646-byte signature and ~0.5M more gas. The relay's own
 * setting decides, never the request (review 12-04, finding 9). A claim card is a curve key: no leanSPHINCS check. */
export const pqKind = (kind: string) => isPQ() && kind !== "claim";

/** One way to say it everywhere. */
export const NO_PRF = "This passkey can't make a post-quantum key. Try another browser or password manager.";

/** Gas the leanSPHINCS check adds to a send: 0.53M measured for the whole Safe transaction on a Base fork
 * (packages/foundry/test/safe/PQBoth.fork.t.sol; the check alone is 83K), plus its 6.2 KB of signature. */
export const PQ_GAS = 600_000n;
/** Gas the extra contracts add to a wallet's first send on a network: the helper, the key's LeanKey and BothSigner
 * (about 1.9M measured for the whole first send, less a plain first send's 0.57M and the check above), plus their
 * 4.6 KB. */
export const PQ_DEPLOY_GAS = 1_300_000n;
/** Networks where the shared verifier is already out (wedgie-pq put it there, 12-09). Anywhere else a wallet's first
 * send puts it out too: 11.6 KB of code, 2.5M gas measured. */
const HAS_VERIFIER = new Set([1, 8453]);
export const PQ_VERIFIER_GAS = 2_900_000n;
const first = (kind: string) => kind.startsWith("first");
/** The gas a post-quantum send of this kind adds, for the fee and the relay's limit. */
export const pqGas = (kind: string, chainId: number) => PQ_GAS + (first(kind) ? PQ_DEPLOY_GAS + (HAS_VERIFIER.has(chainId) ? 0n : PQ_VERIFIER_GAS) : 0n);
/** The bytes it adds (an OP-stack network charges Ethereum's price for each). */
export const pqBytes = (kind: string, chainId: number) => 6_300 + (first(kind) ? 4_700 + (HAS_VERIFIER.has(chainId) ? 0 : 11_700) : 0);
