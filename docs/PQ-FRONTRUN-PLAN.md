# The rolling key can be rolled by anyone: the plan

2026-12-11. From an outside review (Austin, 12-11). **Nothing here is built yet.**

## The finding

`HybridPQSigner.approve()` (the October try, `docs/PQ-HYBRID.md`) can be called by anyone, by itself.

1. The relayer sends one transaction: `approve`, then the Safe's `execTransaction`.
2. Someone copies the `approve` call out of the waiting transaction and sends it alone, first.
3. It passes. The key rolls to the next one, for good. The mark that lets the Safe's transaction through is
   transient, so it is gone when that transaction ends.
4. The relayer's transaction fails (`pq: wrong key`) and nothing is sent.
5. The person signs again with the next key. The same thing can be done again, about 210K gas each time.

Nobody can take money this way. They can stop every send for as long as they keep paying.

## Is it real

Yes, for `HybridPQSigner` only. Read 12-11:

| | Has it? | Why |
|---|---|---|
| `HybridPQSigner` (October, rolling SPHINCS- C11) | **Yes** | `approve` is open, and the roll and the send are two calls |
| pq.instantwallet.io (`BothSigner`, `LeanKey`) | No | No storage, no `approve`, no roll. Both signatures ride inside `execTransaction`. Sent first by someone else, it is the same send |
| The PQ wedgie (wedgie-pq's `BothSigner`, `LeanKey`, `SlhSigner`) | No | The same contracts |
| instantwallet.io | No | No post-quantum code is used there |
| The wedgie rolling idea (`docs/KEY-ROLLING.md`, not built) | No | Its `rotate` is called by the Safe, inside the signed batch: one transaction by design |

The repo's own test `test_approvalDoesNotOutliveItsTx` sends `approve` alone, to show the mark dies. It never
looks at the key after. That is the attack.

What is out there with the old code:

- Not in any app. `hybridSign` is called from the `/pq` lab page only, which sends nothing. The relay takes no `approve`.
- Two demo signers from 10-08: Base `0x6b9787Ce825BF3721810694CF4C54D56D7dB120D`, Ethereum
  `0xaa61d011d9bd752f364cc4f4f0fdb99afecbbb26`. The Base Safe (`0x3628…157e`) holds 0 ETH and 0 USDC (read 12-11).
  The Ethereum Safe was not read: its address is in `broadcast/PQHybridLive.s.sol/1/`.
- The same file is on `main`, on `pq`, and in the `instant-wallet-webcat` repo (an ended experiment).

## The fix

One call does both: the roll and the Safe's send. If the send fails, the roll is undone. `approve` is removed.

```solidity
struct SafeTx { address to; uint256 value; bytes data; uint8 operation; uint256 safeTxGas; uint256 baseGas;
                uint256 gasPrice; address gasToken; address payable refundReceiver; }

function exec(ISafe safe, SafeTx calldata t, bytes calldata signatures,
              bytes32 pkSeed, bytes32 pkRoot, bytes calldata pqSig, bytes32 next) external
```

In order:

1. `h = safe.getTransactionHash(t…, safe.nonce())`. The contract works the hash out itself. Nobody hands it one.
2. The key matches `commit`. `next` is not zero and not `commit`. `pqSig` is good for `pqMessage(h, next)`.
3. `commit = next`, `index + 1`, mark `h` (transient).
4. `require(safe.execTransaction(t…, signatures), "pq: exec failed")`. The Safe calls back `isValidSignature`,
   which is as today: the mark and the passkey's signature.
5. Clear the mark.

`pqMessage` does not change, so the signer in the page (`web/lib/safe/pq/`) does not change.

**Why it takes the Safe's fields and not ready-made call data.** Given any call data, someone passes a harmless
call that succeeds, and the key still rolls. So the contract builds the call to `execTransaction` itself, from the
same fields it hashed in step 1.

**Why the answer must be `true`.** With a gas price or `safeTxGas` set, the Safe returns `false` on a failed inner
call and doesn't revert. That would roll the key for a send that did nothing.

**Why not the review's second way** (name the one allowed sender in `pqMessage`). The relayer's address would have to
be known before the Face ID, and if that relayer is down the signature is good for nothing.

**What someone can still do.** Send the whole `exec` first. Then the person's own send goes through, as they
signed it, and the relayer's copy fails and costs it gas. Any Safe has this. Changed `signatures`, `next` or
fields: it reverts and nothing rolls.

## Build it

On `main` (the files are the same on `pq`; `main` is merged into `pq` after). In order:

1. **`packages/foundry/contracts/pq/HybridPQSigner.sol`**: add `exec` as above, remove `approve`, redo the
   comment at the top (the flow is one call now). A small `ISafe` beside the other two interfaces:
   `nonce`, `getTransactionHash`, `execTransaction`.
2. **`packages/foundry/test/safe/PQHybrid.fork.t.sol`**: `_relay` calls `exec` (no Multicall3). The old tests
   move over as they are: sends and rolls, a retired key, the hash key needed, the passkey needed, the app's
   message, `next` in the signature, gas. New:
   - `approve` is gone: a call to it reverts.
   - **The finding itself:** a stranger sends the relayer's exact `exec` first. Bob has the money, the key rolled
     once, and the relayer's copy reverts.
   - Bad `signatures`: reverts, `commit` and `index` as before.
   - The inner call fails (more USDC than the Safe has), also with `safeTxGas` set so the Safe answers `false`:
     reverts, `commit` and `index` as before.
   - Other fields than the ones signed: `pq: bad sig`, nothing rolls.
   - Signed for a nonce that has passed: `pq: bad sig`.
   - The mark is cleared: a contract calls `exec`, then `isValidSignature(h, …)` in the same transaction, and gets no.
   - Replaces `test_approvalDoesNotOutliveItsTx`.
3. **`packages/foundry/script/PQHybridLive.s.sol`**: each send is one `exec`. Don't run it: no new live copy is
   needed until someone wants one.
4. **`docs/PQ-HYBRID.md`**: the flow, the gas table (measure again; no Multicall3 now, one more call to the Safe
   for the hash), "Why not just put the roll in the Safe batch", step 4 of Next (the relay takes one `exec`), and a
   line under Live runs: the two 10-08 signers are the old code, can be stopped by anyone, hold nothing.
5. **`web/lib/safe/pq/hybrid.ts`**: the comments that say `approve + execTransaction`. No code.
6. **`docs/KEY-ROLLING.md`**: one line under Limits: a roll and the send it comes with are always one call that
   undoes itself. Never a roll anyone can send alone.
7. Merge `main` into `pq`. Tell the reviewer what was done (below).

Check it:

```sh
cd packages/foundry && BASE_RPC_URL=<an Alchemy URL> forge test --ffi --match-path test/safe/PQHybrid.fork.t.sol -vv
cd web && node tools/pq-lab-probe.mjs      # the lab page still signs
```

Not touched: `instant-wallet-webcat` (ended; its copy stays the old one), the two live demo signers (they can't
be changed; nothing is in them), and everything `BothSigner`.

## Limits that stay

- Still the October try: not audited, not in the app, and not the scheme we are moving to (`docs/PQ-PLAN.md`:
  leanSPHINCS only). The fix is so the code in the repo is right and the next rolling design starts from it.
- One `exec` rolls one signer. A Safe that needs two rolling signers for one send can't be done with this.
- A rolling signer can't sign a message off chain (a site's sign-in, `checkNSignatures` in the upgrade): there is no mark.
  As before.
- `exec` takes no ETH. The relayer sends none today.

## For the reviewer

Confirmed. It is in `HybridPQSigner` only, a prototype that no app or relay uses; the two deployed copies are demos
that hold nothing. The wallet at pq.instantwallet.io and the PQ wedgie use `BothSigner`, which keeps no state and
has no separate approval, so they don't have it. Fix: `approve` is replaced by one `exec` that works out the Safe
transaction hash itself, rolls, executes, and reverts the roll unless the Safe returns `true`.
