/**
 * The mempool line under the progress bar (lib/mempool.ts): its words for each case, and the next block's time.
 *   npx tsx tools/mempool-check.mts          the words
 *   npx tsx tools/mempool-check.mts <rpc>    also read a real pending tx from that node (Ethereum)
 */
const g = globalThis as any;
g.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { nextBaseFee, nextBlockIn, poolFrom, poolWords } = await import("../lib/mempool");

let bad = 0;
const ok = (c: boolean, what: string) => (console.log(`${c ? "✓" : "✗"} ${what}`), c || bad++);
const now = 1_000_007_000; // 7 s after a block at 1_000_000

ok(nextBlockIn(1, 1_000_000, now) === 5, "Ethereum: 7 s after a block, the next is in 5 s");
ok(nextBlockIn(1, 1_000_000, now + 12_000) === 5, "a missed block: on to the one after");
ok(nextBlockIn(100, 1_000_000, now) === 3, "Gnosis: 5 s blocks");
ok(nextBaseFee({ baseFeePerGas: 800n, gasUsed: 30n, gasLimit: 30n }) === 900n, "a full block: the base fee goes up an eighth");
ok(nextBaseFee({ baseFeePerGas: 800n, gasUsed: 0n, gasLimit: 30n }) === 700n, "an empty block: down an eighth");
const say = (p: any) => poolWords(1, { blockTime: 1_000_000, ...p }, now);
ok(say({ at: "none", mine: true }) === "Not in your node's mempool yet.", say({ at: "none", mine: true }));
ok(say({ at: "none" }) === "Not in the mempool yet.", say({ at: "none" }));
ok(say({ at: "pool", inNext: true, nextCount: 200 }) === "In the mempool. Should make the next block in 5 s.", say({ at: "pool", inNext: true }));
ok(say({ at: "pool", inNext: false, nextCount: 212 }) === "In the mempool, behind 212 others. Next block in 5 s.", say({ at: "pool", inNext: false, nextCount: 212 }));
ok(say({ at: "pool" }) === "In the mempool. Next block in 5 s.", say({ at: "pool" }));
ok(say({ at: "pool", cap: 400_000_000n, nextBase: 600_000_000n, inNext: false, nextCount: 9 }) === "In the mempool. Pays 0.4 gwei, the next block needs 0.6.", say({ at: "pool", cap: 400_000_000n, nextBase: 600_000_000n }));
ok(say({ at: "block" }) === "In a block. Checking the result…", say({ at: "block" }));

const rpc = process.argv[2];
if (rpc) {
  const { createPublicClient, http } = await import("viem");
  const { mainnet } = await import("viem/chains");
  const pc = createPublicClient({ chain: mainnet, transport: http(rpc) });
  const [latest, pending] = await Promise.all([pc.getBlock(), pc.getBlock({ blockTag: "pending" })]);
  console.log(`latest ${latest.number}, pending ${pending.number} with ${pending.transactions.length} txs, next base fee ${nextBaseFee(latest)}`);
  ok(pending.number !== latest.number && pending.transactions.length > 0, "the node builds a pending block");
  const tx = await pc.getTransaction({ hash: pending.transactions[0] as `0x${string}` }).catch(() => null);
  ok(!!tx, "a tx from the pending block is found by its hash");
  const p = await poolFrom(pc as any, pending.transactions[0] as `0x${string}`);
  console.log(p, p && poolWords(1, p, Date.now()));
  ok(p?.at === "block" || (p?.at === "pool" && p.inNext === true), "that tx: in the node's next block (or just mined)");
  const none = await poolFrom(pc as any, `0x${"12".repeat(32)}`);
  ok(none?.at === "none", "an unknown hash: not in the mempool");
}
process.exit(bad ? 1 : 0);
