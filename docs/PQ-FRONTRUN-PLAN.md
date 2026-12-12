# The rolling key can be rolled by anyone: the plan

**Done 12-11: deleted, not mended** (Austin: 'yes delete'). The write-up is `docs/PQ-ROLLING-KEY-FINDING.md`. What
follows is the plan as it was.

2026-12-11. From an outside review (Austin, 12-11). **Nothing here is built yet.** The fix as first written is
wrong in two places: see "Read this first".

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

## Read this first: the fix below has two holes, and deleting is better

Found 12-11 by the session that came to build it. Both are right.

1. **A fake Safe.** `exec` asks the Safe it is handed for the hash. Someone hands it a contract of their own
   that answers with the real hash and says the send worked. The key rolls, nothing is sent: the same attack.
   Mend: the signer holds its one Safe's address from the start (immutable), or works the hash out itself
   (Safe's EIP-712 hash from the network, the Safe's address, the fields, `safe.nonce()`).
2. **The passkey is skipped.** `exec` makes the signer the caller of `execTransaction`. Safe 1.5.0 takes an owner
   who is the caller with no signature at all (`Safe.sol` line 328, the `v == 1` kind: `executor != currentOwner`
   is the only check). So `signatures` naming the signer that way pass with the hash key alone. Mend: `exec`
   takes the passkey's signature as its own argument and checks it itself (`p256.isValidSignature(h, …)`)
   before it rolls. Then it builds the `v == 1` signature itself, takes no `signatures` from the caller, and the
   mark and `isValidSignature` can go. Needs a fork test either way.

**Delete it instead (my pick, Austin to say).** Two holes in a first try at mending 67 lines is the sign: this is
our own unaudited security contract, no app uses it, and it is not the scheme we are moving to
(`docs/PQ-PLAN.md`). `docs/FIX-LIST.md` kept it on purpose once, so this is Austin's call.

What goes, on `main`, then merged into `pq`:

- `packages/foundry/contracts/pq/HybridPQSigner.sol`, `SphincsC11Asm.sol`
- `packages/foundry/test/safe/PQHybrid.fork.t.sol`, `script/PQHybridLive.s.sol` (its `broadcast/` record stays: it is what was sent)
- `web/lib/safe/pq/hybrid.ts`, `message.ts`, `worker.ts`, `sphincs.ts`; `web/app/pq/page.tsx`;
  `web/tools/pq-sign.mts`, `pq-lab-probe.mjs`. Check first that nothing else takes them in (read 12-11 on `pq`:
  nothing does; the leanSPHINCS files are their own).
- `docs/PQ-HYBRID.md` stays as the record, with a line at the top: taken out 12-11, why, the last commit that
  has the code, and that the two 10-08 signers on chain can be stopped by anyone and hold nothing.
- `docs/KEY-ROLLING.md` gets the three rules for any later rolling signer: the roll and the send are one call
  that undoes itself; the signer never trusts a Safe or a hash it is handed; a signer that calls the Safe itself
  must check every key itself.
- The lines that point at it: `docs/PLAN.md` 552, `docs/FIX-LIST.md` 249-259, `docs/PQ.md`'s last "Later" paragraph.

The rest of this file is the first plan, as written. If it is mended and not deleted, both holes above come first.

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
has no separate approval, so they don't have it. What we did: (deleted the prototype | replaced `approve` with one
`exec` bound to its Safe, which checks both keys itself, rolls, executes, and reverts the roll unless the Safe
returns `true`). Say which when it is done.
