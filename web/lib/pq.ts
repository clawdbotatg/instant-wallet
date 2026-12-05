/**
 * The post-quantum test site (docs/PQ.md): pq.instantwallet.io, and a copy on your own computer at
 * local.pq.instantwallet.io. EXPERIMENTAL, UNAUDITED. There a wallet's signer needs the passkey AND an SLH-DSA key
 * (lib/safe/pq/slh.ts). Its passkeys belong to pq.instantwallet.io, so they are never instantwallet.io's wallets.
 * Everywhere else this is false and nothing changes.
 */
export const isPQHost = (host: string) => /^(local\.)?pq\./.test(host.split(":")[0]);
export const isPQ = () => process.env.NEXT_PUBLIC_PQ === "1" || (typeof window !== "undefined" && isPQHost(window.location.hostname));

/** A send the post-quantum site's relay makes carries a 7,856-byte signature and ~1.4M more gas. The relay's own
 * setting decides, never the request (review 12-04, finding 9). A claim card is a curve key: no SLH-DSA check. */
export const pqKind = (kind: string) => isPQ() && kind !== "claim";

/** One way to say it everywhere. */
export const NO_PRF = "This passkey can't make a post-quantum key. Try another browser or password manager.";

/** Gas the SLH-DSA check adds to a send: 1.23M measured for the whole Safe transaction on a Base fork
 * (packages/foundry/test/safe/PQBoth.fork.t.sol), plus its 8.4 KB of signature. */
export const PQ_GAS = 1_400_000n;
/** Gas the two extra contracts add to a wallet's first send on a network (2.63M measured for all of it, less a
 * plain first send's 0.57M and the check above), plus their 4.3 KB. */
export const PQ_DEPLOY_GAS = 1_000_000n;
/** The gas a post-quantum send of this kind adds, for the fee and the relay's limit. */
export const pqGas = (kind: string) => PQ_GAS + (kind.startsWith("first") ? PQ_DEPLOY_GAS : 0n);
/** The bytes it adds (an OP-stack network charges Ethereum's price for each). */
export const pqBytes = (kind: string) => 8_500 + (kind.startsWith("first") ? 4_400 : 0);
