# The rolling key can be rolled by anyone: finding, fix, open points

2026-12-11. For the reviewer who reported it. Our working notes are in `docs/PQ-FRONTRUN-PLAN.md`.

**Status: the prototype is removed (2026-12-11).** The finding was confirmed and tested first. We did not mend it
(section 7 says why). On `main`: commit `0189f8c`. On `pq`: the commit that carries this line. The mended design
is kept below for the record; it was never built.

What is tested and what is not:

- **The finding: tested on a Base fork** (`test_findingAnyoneCanRollTheKey`). A stranger sends `approve` alone,
  the key rolls, the relayer's transaction reverts, no money moves.
- **A second way to lock the signer, found in this review: tested** (`test_findingHashKeyAloneLocksTheSigner`).
- **The Safe rule behind hole B: tested** against the real Safe 1.5.0 on the fork
  (`test_safeTakesAnOwnerWhoIsTheCallerWithNoKeys`).
- **Hole A and the mended design: not built, not compiled, not tested.** They are from reading.

All three tests were in `packages/foundry/test/safe/PQHybrid.fork.t.sol`, which went with the prototype. To read
or run them, check out commit `fa9974a` on `pq`: the last one with the code. How the write-up was checked: section 8.

## 1. The finding

Contract: `packages/foundry/contracts/pq/HybridPQSigner.sol` (October prototype, `docs/PQ-HYBRID.md`). A Safe
owner that needs a passkey (P-256) signature and a SPHINCS- C11 signature. It stores `commit`, the hash of the
current hash key, and rolls to the next key on every send.

The relayer sends one transaction through Multicall3:

1. `approve(safeTxHash, pkSeed, pkRoot, pqSig, next)`: checks the hash key and its signature, sets
   `commit = next`, and marks `safeTxHash` in transient storage.
2. `safe.execTransaction(...)`: the Safe calls `isValidSignature`, which needs the mark and the passkey signature.

`approve` is open to any caller and is a call of its own. The roll is kept in storage. The mark is transient.

The attack:

1. Copy the `approve` call out of the relayer's waiting transaction. Send it alone, first.
2. It passes. `commit` is now the next key. The mark is gone when that transaction ends.
3. The relayer's transaction reverts at `approve` with `pq: wrong key`. Nothing is sent.
4. The user signs again with the next key. The attacker does it again.

What the attacker needs: to see the waiting transaction. A relayer transaction that failed on chain for any
other reason also shows an `approve` that is still good.

Cost to the attacker: about 230K gas each time (21K base, 64K for the signature's calldata, 145K for
`approve`; from the numbers in `docs/PQ-HYBRID.md`, not measured again). The relayer loses its reverted
transaction each time. No money can be taken. Every send can be stopped for as long as the attacker pays.

### More in the same contract (found in this review)

Nothing here takes money or sends with one key. `isValidSignature` needs the mark and the passkey over the same
hash, `pqMessage` names the chain, the signer and `index`, and the Safe's hash names the Safe and its nonce.

- **The hash key alone can lock the signer. Medium.** `approve` needs no passkey. Whoever holds or breaks the
  current hash key can roll to a key only they have, at any time, with no send waiting. The owner's next key is
  then refused for good. Only the Safe's recovery gets out of it. Tested.
- **A failed send can still use up the key. Low.** If the user signed `safeTxGas > 0` or `gasPrice > 0`, the Safe
  returns `false` on a failed inner call and does not revert (`Safe.sol` v1.5.0 line 184). Multicall3 does not
  look at that answer. The key and the Safe's nonce are both spent and nothing was sent. The tests only use zeros.
- **The mark is never cleared. Low.** For the rest of the transaction any contract gets a yes for that one hash
  with the passkey signature, which is public. The Safe can't take it twice: its nonce has moved. It would matter
  only to something else that asks this signer about that exact hash.
- **Old passkey signatures still count. Low.** The passkey's signer was the Safe's one owner before the swap. A
  passkey signature made then, for a nonce not yet used, is still a good passkey half after it.
- **The same hash keys on every chain. Low.** The PRF salt for key N has no chain and no signer in it
  (`web/lib/safe/pq/message.ts` line 6). Key N on Base is key N on Ethereum. Signatures don't carry over
  (`pqMessage` names the chain), but a public key shown on one chain is still the hidden one on the other. So
  "each public key is seen once, then retired" (`docs/PQ-HYBRID.md`) is not true across chains.

## 2. What has it

| | Has it? | Why |
|---|---|---|
| `HybridPQSigner` (October, rolling SPHINCS- C11) | **Yes** | `approve` is open, and the roll and the send are two calls |
| pq.instantwallet.io (`BothSigner` + `LeanKey`) | No | See below |
| The PQ wedgie (wedgie-pq: the same `BothSigner`) | No | The same source and creation code |
| instantwallet.io | No | It uses no post-quantum code |

`BothSigner` (source: `github.com/clawdbotatg/wedgie-pq`, `contracts/src/BothSigner.sol`; read 12-11):

- No storage. Two immutables, set in the constructor (they differ per wallet). Nothing rolls.
- No `approve`. Every function is `view`: `isValidSignature` (two forms), `verify`, `slhHash` and the getters.
- Both signatures ride inside `execTransaction`'s `signatures`. Someone who sends that call first sends the
  same transaction the user signed.
- It makes no call except `staticcall`, so it can never be the caller of a Safe (this matters for hole B below).

Not part of this check: `LeanKey` and the passkey's P-256 signer (their sources were not read here), and each
live Safe's version, owners, threshold, modules and guard.

One thing `BothSigner`'s own comment warns of, the same as the fourth point above: the passkey signs the Safe's
hash itself. In a wallet that was upgraded, a passkey signature made before the upgrade, for a nonce not yet
used, is still a good passkey half. The post-quantum half is still needed.

Where the old code is:

- No app or relay uses it. `hybridSign` is called only from the `/pq` lab page, which sends nothing. The relay
  takes no `approve`.
- Two demo copies from 2026-10-08. They can't be changed. Read on chain 12-11 (addresses from
  `packages/foundry/broadcast/PQHybridLive.s.sol/{8453,1}/run-latest.json`):

| | Base | Ethereum |
|---|---|---|
| Signer | `0x6b9787Ce825BF3721810694CF4C54D56D7dB120D` | `0xAa61D011D9Bd752f364CC4f4f0fdb99afEcbbb26` |
| Safe | `0x3628dBDc63A6ddCc87b6656C35EDe87B9C14157e` | `0xcEec7E43A1727E16C7Aa2c66971879353f4Aa3Bc` |
| Safe's owners | the signer only | the signer only |
| ETH / USDC in the Safe | 0 / 0 | 0 / 0 |
| Signer's `index` | 2 | 2 |

  `index` 2 is the two demo sends each. Nobody has used the bug on them. Anyone can stop them; nothing is in them.

## 3. Our first fix, and two holes in it

The first fix: replace `approve` with one call that rolls and sends, and reverts unless the Safe returns `true`.

```solidity
function exec(ISafe safe, SafeTx calldata t, bytes calldata signatures,
              bytes32 pkSeed, bytes32 pkRoot, bytes calldata pqSig, bytes32 next) external
// h = safe.getTransactionHash(t…, safe.nonce()); check the hash key over pqMessage(h, next); roll; mark h;
// require(safe.execTransaction(t…, signatures)); clear the mark.
```

It is wrong in two places. Both were found by a second read before anything was built.

**Hole A: a fake Safe.** `exec` asks the `safe` it is handed for the hash. An attacker hands it their own
contract. That contract's `getTransactionHash` returns the user's real hash, and its `execTransaction` returns
`true` and does nothing. The hash-key signature checks, the key rolls, nothing is sent. This is the finding
again, for the same price plus one small deploy. From reading; not tested.

**Hole B: the passkey is skipped.** `exec` makes the signer the caller of `execTransaction`. Safe passes its
caller to the signature check (`Safe.sol` v1.5.0 line 147: `checkSignatures(msg.sender, txHash, signatures)`).
For a signature of kind `v == 1`, an owner who is the caller needs nothing else (line 328:
`if (executor != currentOwner && approvedHashes[currentOwner][dataHash] == 0) revertWithError("GS025");`). So a
caller passes `signatures = {r: the signer, s: 0, v: 1}`. The Safe never calls `isValidSignature`, and the
passkey signature is never checked. The hash key alone moves the Safe. The wallet is no longer two keys.

- Safe says so itself (line 349): a caller who is an owner "can trivially sign any hash".
- The same rule is in Safe 1.4.1 (`Safe.sol` line 321) and 1.3.0 (`GnosisSafe.sol` line 291), with `msg.sender`.
- On a Safe that needs more than one signature, the signer as caller counts as one of them with no key check.
- **Tested** on the fork: with the signer as the caller, those 65 bytes move the money with no passkey and no
  hash key; the same bytes from anyone else are refused.

Hole B takes no money by itself (the attacker still needs a hash-key signature), but it removes the reason
the contract exists: someone who breaks or steals the hash key needs nothing more.

The root of B: `signatures` is chosen by the caller and neither key signs it.

## 4. The mended design (not built)

**A sketch. It does not compile as shown: do not copy it.** It needs a nine-field `SafeTx`, an `ISafe`
interface, a constructor that sets `safe`, `address payable refundReceiver`, and probably scoping for stack depth.

```solidity
ISafe public immutable safe;            // the one Safe this signer serves

function exec(SafeTx calldata t, bytes calldata passkeySig,
              bytes32 pkSeed, bytes32 pkRoot, bytes calldata pqSig, bytes32 next) external {
    bytes32 h = safe.getTransactionHash(t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas,
                                        t.gasPrice, t.gasToken, t.refundReceiver, safe.nonce());
    require(keccak256(abi.encode(pkSeed, pkRoot)) == commit, "pq: wrong key");
    require(next != bytes32(0) && next != commit, "pq: bad next");
    require(verifier.verify(pkSeed, pkRoot, pqMessage(h, next), pqSig), "pq: bad sig");
    require(p256.isValidSignature(h, passkeySig) == MAGIC, "pq: bad passkey");
    commit = next;
    emit Rolled(++index, next);
    bytes memory sig = abi.encodePacked(bytes32(uint256(uint160(address(this)))), bytes32(0), uint8(1));
    require(safe.execTransaction(t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas,
                                 t.gasPrice, t.gasToken, t.refundReceiver, sig), "pq: exec failed");
}
```

What changed from the first fix:

- **The Safe is fixed at deploy** (mends A). The caller can't name one. Another way: keep `safe` as an argument
  and work the EIP-712 hash out in the signer from `block.chainid`, the Safe's address and the fields. A fake
  Safe then gives a different hash and `pq: bad sig`. The immutable is simpler. Its cost: the Safe's address must
  be known before the signer is made. With Safe's own factory that address comes from the first owners, so the
  signer is swapped in later (`swapOwner`). To be a first owner it needs a factory of its own: make the Safe
  with no setup, make the signer for it, set the Safe up, all in one transaction. **That factory must make the
  Safe itself, from a salt that names the passkey and the first `commit`, and must revert if the address has
  code.** A Safe with no setup, made where a stranger can make it first, can be set up by that stranger.
- **`exec` checks both keys itself** (mends B), before it rolls.
- **`exec` builds the `v == 1` signature itself** and takes no `signatures` from the caller.
- **No mark, no `isValidSignature`.** Nothing transient is left to reason about.
- `pqMessage` is as before: `keccak256(abi.encode(DOMAIN, block.chainid, address(this), index, safeTxHash, next))`.

Kept from the first fix:

- **The contract takes the Safe's fields, not ready-made call data.** Given call data, someone passes a harmless
  call that succeeds and the key still rolls.
- **The Safe must answer `true`.** With `safeTxGas` or `gasPrice` set, Safe returns `false` on a failed inner
  call and does not revert (`Safe.sol` v1.5.0 line 184). Without the `require`, the key would roll for a send
  that did nothing.

What it does, by reading: the roll and the send revert together, so no call rolls without a send. Running out of
gas in the Safe, an answer of `false`, or a revert all undo the roll. An attacker can't keep the send and drop
the roll, or the other way round. Reading `safe.nonce()` before the call is safe: only the two signature checks
run in between, and both are read-only calls.

**Why not the review's second way** (name the allowed sender in `pqMessage`). The relayer's address would have
to be known before the user signs, and if that relayer is down the signature is good for nothing.

## 5. Open points and edge cases of the mended design

**Sending and gas**

1. **The whole `exec` sent first by someone else.** The user's send goes through as signed. The relayer's copy
   reverts at `pq: wrong key` and costs it gas. Any Safe has this.
2. **Who gets the Safe's refund.** With `gasPrice > 0` and `refundReceiver = 0`, Safe pays `tx.origin` (line
   225): the front-runner in point 1. Name the relayer as `refundReceiver`, or use `gasPrice = 0`. Two more
   things about refunds: the Safe only measures its own inner call, so the signer's check and the 4 KB of
   calldata must be counted in the signed `baseGas`; and a refund in a token is not capped at the real gas price
   (line 232), only one in ETH is (line 228).
3. **A failed send pays the relayer nothing.** A plain Safe with `gasPrice > 0` pays the refund even when the
   inner call fails. Here the whole call reverts, so the relayer pays for the whole transaction (about 210K gas
   plus the inner call's) and gets nothing. Anyone who can make the inner call fail between the relayer's dry
   run and the block costs the relayer that gas. That includes the user.
4. **Too little gas.** With `safeTxGas = 0`, a caller can give just enough gas for the Safe's call to start. If
   the inner call fails, the whole call reverts and nothing rolls. But a target that catches its own out-of-gas
   and returns success would do less than the user meant. This is true of any Safe transaction a stranger can
   send. Set `safeTxGas` for such calls: Safe then checks the gas first (line 174, `GS010`). And `gasPrice > 0`
   with `safeTxGas = 0` hands the inner call no gas at all (line 180), so such a send can't work.
5. **A failed send stays good.** Nothing rolled and the nonce didn't move, so the same `exec` can be sent later
   by anyone, if it would then succeed (money arrives, a price comes back). It has no end date. To cancel it,
   another send at the same nonce has to land. Signing one is not enough: until the nonce moves, either can
   go through. A plain Safe with `safeTxGas > 0` uses up the nonce on a failed send. This design never does.

**The keys**

6. **A key can sign more than once.** A failed or dropped send has already shown the public key and one
   signature, and the roll was undone. The retry is signed by the same key. `docs/PQ-HYBRID.md` says "each
   public key is seen once, then retired": that becomes "seen from the first broadcast until a send lands". That
   doc gives C11 full strength to 2^14 signatures per key (not checked here), so the count is not close. The
   same key is used on every chain until the salt names the chain, so the count is per key across chains. The
   page should still sign the same message the same way and refuse past a small number per key. Not designed yet.
7. **A second send can be signed ahead.** Its nonce, its `index` and its key are all known before the first
   lands. It can only land after the first.
8. **A wrong `next` locks the signer.** If the page signs a `next` it can't make the key for, no later send
   can pass. The contract can't check this. A wrong first `commit` at deploy does the same. The Safe's 7-day
   recovery does not use the hash key and still works. This was true before.
9. **The passkey signature is public and has no end date.** As with any passkey Safe. It names neither `index`
   nor `next`.
10. **`next` is signed by the hash key alone. Medium.** Someone who holds the hash key and nothing else takes
    the public passkey signature from a waiting `exec`, signs their own `next`, and sends first. The user's send
    lands as signed, but the signer now rolls to the attacker's key. The user is locked out, and from then on
    that attacker needs only a passkey signature. We know no cheap way to mend it: the passkey signs before
    the next key exists (`docs/PQ-HYBRID.md`, "Why not just put the roll in the Safe batch"). It is the same
    weakness as "the hash key alone can lock the signer" in section 1.

**The Safe**

11. **The signer is the Safe's caller, so every key check is its job.** After this change, any function on
    the signer that reaches `execTransaction` moves the Safe with no signature. `exec` must stay the only one,
    and the signer must never call `approveHash`.
12. **Re-entry.** `commit` and `index` are written before the call to the Safe. A call back into `exec` during
    the send needs key N+1's signature for the next nonce. With a send signed ahead (point 7) that can happen:
    the second send then runs inside the first, before the first one's guard check at the end.
13. **Threshold 1 only.** The signature `exec` builds is the signer's alone, so the Safe must need one
    signature. Raising the threshold strands the signer (`GS020`). Other owners at threshold 1 work, but then
    the Safe is not two-key: any one of them sends alone. Two rolling signers on one Safe can't both be the caller.
14. **Ways the signer gets stuck.** The threshold goes above 1, the signer is removed as an owner, a guard
    refuses it, or the Safe moves to code without the caller rule. None of these rolls the key.
15. **Ways around the signer.** Modules, other owners and recovery move the Safe without it, and today they are
    curve keys only. The two-key claim holds only for a Safe whose one owner is this signer, at threshold 1,
    with no module that a curve key alone controls.
16. **No signed messages off chain, no modules.** With no `isValidSignature`, the signer can't sign an EIP-1271
    message (a site's sign-in, a CoW order, a permit), and a module that calls `checkNSignatures` can't count
    it. A message signed on chain through the Safe's own delegatecall library may still work (not checked). The
    October code could say yes to a hash only inside `approve`'s own transaction.
17. **A guard sees the signer as the sender,** not the relayer, and is handed only the 65 bytes `exec` built.
18. **`exec` takes no ETH.** The relayer sends none today.
19. **`operation = 1` (delegatecall) passes through,** as in any Safe. A delegatecall can write the Safe's own
    storage: approve a hash for the signer, change the owners or the Safe's code, set the nonce back. `index`
    still stops an old `exec` from being sent again.

## 6. Tests the mended design needs

None written. The three tests that were run are about the October code and the Safe rule (top of this file).

- No call rolls without a send: bad passkey, inner call fails (with and without `safeTxGas`), too little gas.
- A stranger sends the relayer's exact `exec` first: the money moved once, the key rolled once, the relayer's
  copy reverts (point 1).
- Hole A: `exec` can't be pointed at another contract (or, with `safe` as an argument: a fake Safe gets `pq: bad sig`).
- Hole B: no passkey signature, or the wrong passkey: reverts, `commit` and `index` as before.
- Other fields than the ones signed: `pq: bad sig`. A send signed for a key that has since rolled: `pq: wrong key`.
- The 65-byte signature against a real Safe 1.5.0, threshold 2, the signer removed, a guard set, each refund
  path, a second send signed ahead and run by re-entry, a delegatecall send.
- A call to `approve` or `isValidSignature`: gone.

## 7. What we did

Removed the prototype. Our first try at mending 67 lines had two holes, and the mended design still has point 10.
It is our own unaudited contract, no app uses it, and it is not the scheme we use now (`docs/PQ.md`:
leanSPHINCS with the stateless `BothSigner`).

- **First:** the three tests above, so the record shows the finding before the code went (`fa9974a`).
- **Gone:** `HybridPQSigner.sol`, `SphincsC11Asm.sol`, their fork test and deploy script, the page-side signer
  (`web/lib/safe/pq/hybrid.ts`, `message.ts`, `worker.ts`, `sphincs.ts`), the `/pq` lab page and its two tools.
  Checked 12-11 on `pq`: nothing in the live wallet uses them.
- **Stays:** `docs/PQ-HYBRID.md` as the record, marked at the top: when the code went, why, and the last
  commit that has it. The mark says its "Next" list and "seen once, then retired" no longer stand.
  The deploy records in `broadcast/` stay: they are what was sent.
- **The two demo signers on chain** stay as they are. They can't be changed and hold nothing.
- **Six rules for any later rolling signer** are now in `docs/KEY-ROLLING.md`:
  1. A roll and the send it comes with are one call that undoes itself.
  2. The signer never trusts a Safe or a hash it is handed.
  3. A signer that calls the Safe itself checks every key itself, and is for a Safe at threshold 1 only.
  4. The next key is named by every key, or the write-up says plainly which key alone can name it.
  5. A key's secret is made from the chain and the signer too, never from a counter alone.
  6. A Safe made with no setup is made and set up by one factory, in one transaction.

Checked after the removal: type-check, the wallet's same-check and `forge build` pass on both branches.

## 8. How this was checked

- **Fork tests** (Base fork, the real Safe 1.5.0): the three named at the top, plus the prototype's eight older
  tests. 11 of 11 pass.
- **Safe's source,** read at the tags: v1.5.0 `Safe.sol` lines 147, 174, 180, 184, 225, 228, 232, 328, 349;
  v1.4.1 `Safe.sol` line 321; v1.3.0 `GnosisSafe.sol` line 291.
- **The chain,** read 12-11: both demo Safes (owners, ETH, USDC) and both signers' `index`.
- **Two machine reviews of this write-up.** A second coding agent checked the claims, the on-chain reads and
  one test. Then Claude Mythos 5.2 read this file with the prototype, its tests, `BothSigner` and Safe 1.5.0's
  `Safe.sol`. It only reads what it is sent and runs nothing. It confirmed the finding and both holes, marked
  one open point wrong and six not exact (all put right above), and found what are now the hash-key-alone lock
  (section 1 and point 10), the factory rule in section 4, the same keys on every chain, and points 13 to 15.
- **Not checked by anyone:** `LeanKey`, the P-256 signer, the SPHINCS- C11 verifier and its 2^14 limit, the
  gas numbers (copied from `docs/PQ-HYBRID.md`), and the mended design in any compiler.
