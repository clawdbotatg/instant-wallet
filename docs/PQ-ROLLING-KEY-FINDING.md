# The rolling key can be rolled by anyone: finding, fix, open points

2026-12-11. For the reviewer who reported it. Our working notes are in `docs/PQ-FRONTRUN-PLAN.md`.

**Status: no code has changed yet.** The finding is confirmed. Our pick is to remove the prototype, not mend it
(why: "What we plan to do"). The mended design is written out below so it can be checked either way.

What is tested and what is not:

- The finding: confirmed by reading, and the repo's own test already sends `approve` alone and it passes
  (`test_approvalDoesNotOutliveItsTx`). No new test written.
- The two holes in our first fix: found by reading Safe 1.5.0's source. **No fork test run.**
- The mended design: **not built, not tested.**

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

Cost to the attacker: about 210K gas each time (145K for `approve`, 64K for the signature's calldata;
`docs/PQ-HYBRID.md`). No money can be taken. Every send can be stopped for as long as the attacker pays.

## 2. What has it

| | Has it? | Why |
|---|---|---|
| `HybridPQSigner` (October, rolling SPHINCS- C11) | **Yes** | `approve` is open, and the roll and the send are two calls |
| pq.instantwallet.io (`BothSigner` + `LeanKey`) | No | See below |
| The PQ wedgie (wedgie-pq: the same `BothSigner`) | No | The same contract, byte for byte |
| instantwallet.io | No | It uses no post-quantum code |

`BothSigner` (source: `github.com/clawdbotatg/wedgie-pq`, `contracts/src/BothSigner.sol`; read 12-11):

- No storage. Two immutables, set in the constructor. Nothing rolls.
- No `approve`. Its only entry points are `isValidSignature` and `verify`, both `view`.
- Both signatures ride inside `execTransaction`'s `signatures`. Someone who sends that call first sends the
  same transaction the user signed.
- It makes no call except `staticcall`, so it can never be the caller of a Safe (this matters for hole B below).

Where the old code is:

- No app or relay uses it. `hybridSign` is called only from the `/pq` lab page, which sends nothing. The relay
  takes no `approve`.
- Two demo copies from 2026-10-08. They can't be changed. Read on chain 12-11:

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
again, for the same price plus one small deploy.

**Hole B: the passkey is skipped.** `exec` makes the signer the caller of `execTransaction`. Safe passes its
caller to the signature check (`Safe.sol` v1.5.0 line 147: `checkSignatures(msg.sender, txHash, signatures)`).
For a signature of kind `v == 1`, an owner who is the caller needs nothing else (line 328:
`if (executor != currentOwner && approvedHashes[currentOwner][dataHash] == 0) revert GS025`). So a caller passes
`signatures = {r: the signer, s: 0, v: 1}`. The Safe never calls `isValidSignature`, and the passkey signature is
never checked. The hash key alone moves the Safe. The wallet is no longer two keys. Safe 1.3.0 and 1.4.1 have
the same rule with `msg.sender`.

Hole B takes no money by itself (the attacker still needs a hash-key signature), but it removes the reason
the contract exists: someone who breaks or steals the hash key needs nothing more.

## 4. The mended design (not built)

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
  Safe then gives a different hash and `pq: bad sig`. The immutable is simpler. Its cost: the Safe's address must be
  known before the signer is made. With Safe's own factory that address comes from the first owners, so the
  signer is swapped in later (`swapOwner`). To be a first owner it needs a factory of its own: make the Safe
  with no setup, make the signer for it, set the Safe up, all in one transaction.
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

**Why not the review's second way** (name the allowed sender in `pqMessage`). The relayer's address would have
to be known before the user signs, and if that relayer is down the signature is good for nothing.

## 5. Open points and edge cases of the mended design

**Sending and gas**

1. **The whole `exec` sent first by someone else.** The user's send goes through as signed. The relayer's copy
   reverts at `pq: wrong key` and costs it gas. Any Safe has this.
2. **Who gets the Safe's refund.** With `gasPrice > 0` and `refundReceiver = 0`, Safe pays `tx.origin`: the
   front-runner in point 1. Name the relayer as `refundReceiver`, or use `gasPrice = 0`.
3. **A failed send pays the relayer nothing.** A plain Safe with `gasPrice > 0` pays the refund even when the
   inner call fails. Here the whole call reverts, so the relayer pays for the signature check (about 118K gas)
   and gets nothing. Anyone who can make the inner call fail between the relayer's dry run and the block (move
   a price past a swap's limit) costs the relayer that gas.
4. **Too little gas.** With `safeTxGas = 0`, a caller can give just enough gas for the Safe's call to start. If
   the inner call fails, the whole call reverts and nothing rolls. But a target that catches its own out-of-gas
   and returns success would do less than the user meant. This is true of any Safe transaction a stranger can send.
   Set `safeTxGas` for such calls: Safe then checks the gas first (line 174, `GS010`).
5. **A failed send stays good.** Nothing rolled and the nonce didn't move, so the same `exec` can be sent later
   by anyone, if it would then succeed (money arrives, a price comes back). It has no end date. To cancel it,
   another send at the same nonce has to land. Signing one is not enough: until the nonce moves, either can
   go through.

**The keys**

6. **A key can sign more than once.** A failed or dropped send has already shown the public key and one
   signature, and the roll was undone. The retry is signed by the same key. `docs/PQ-HYBRID.md` says "each
   public key is seen once, then retired": that becomes "seen from the first broadcast until a send lands". C11
   is at full strength to 2^14 signatures per key, so the count is not close. The page should still sign the
   same message the same way (same randomizer) and refuse past a small number per key. Not designed yet.
7. **One send at a time.** A signature names the Safe's nonce and the key's `index`. A second send can only be
   signed after the first lands.
8. **A wrong `next` locks the signer.** If the page signs a `next` it can't make the key for, no later send
   can pass. The contract can't check this. The Safe's 7-day recovery does not use the hash key and still
   works. This was true before.
9. **The passkey signature is public and has no end date.** As with any passkey Safe.

**The Safe**

10. **The signer is the Safe's caller, so every key check is its job.** After this change, any function on
    the signer that reaches `execTransaction` moves the Safe with no signature. `exec` must stay the only one,
    and the signer must never call `approveHash`.
11. **Re-entry.** `commit` and `index` are written before the call to the Safe. A call back into `exec` during
    the send needs key N+1's signature for the next nonce: that is one more signed send, in order.
12. **One owner, threshold 1 only.** The signature `exec` builds is the signer's alone. A Safe that needs more
    owners would need their signatures passed in and placed in address order. Two rolling signers on one Safe
    can't both be the caller, so that can't work.
13. **No signed messages, no modules.** With no `isValidSignature`, the signer can't sign an EIP-1271 message
    (a site's sign-in, a CoW order, a permit), and a module that calls `checkNSignatures` can't count it. The
    October code couldn't either: its mark only lived inside `approve`'s transaction.
14. **A guard sees the signer as the sender,** not the relayer.
15. **`exec` takes no ETH.** The relayer sends none today.
16. **`operation = 1` (delegatecall) passes through,** as in any Safe.

**Tests the mended design needs** (none written):

- The finding: a stranger sends the relayer's exact `exec` first. The money moved once, the key rolled once,
  the relayer's copy reverts.
- Hole A: `exec` can't be pointed at another contract (or, with `safe` as an argument: a fake Safe gets `pq: bad sig`).
- Hole B: no passkey signature, or the wrong passkey: reverts, `commit` and `index` as before.
- The inner call fails, with and without `safeTxGas`: reverts, `commit` and `index` as before.
- Other fields than the ones signed, or a nonce that has passed: `pq: bad sig`.
- A call to `approve` or `isValidSignature`: gone.

## 6. What we plan to do

Remove the prototype. Our first try at mending 67 lines had two holes. It is our own unaudited contract, no app
uses it, and it is not the scheme we use now (`docs/PQ.md`: leanSPHINCS with the stateless `BothSigner`).

- **Goes:** `HybridPQSigner.sol`, `SphincsC11Asm.sol`, their fork test and deploy script, the page-side signer
  (`web/lib/safe/pq/hybrid.ts`, `message.ts`, `worker.ts`, `sphincs.ts`), the `/pq` lab page and its two tools.
  Checked 12-11 on `pq`: nothing in the live wallet uses them.
- **Stays:** `docs/PQ-HYBRID.md` as the record, with a line at the top: when the code went, why, and the
  last commit that has it. The deploy records in `broadcast/` stay: they are what was sent.
- **The two demo signers on chain** stay as they are. They can't be changed and hold nothing.
- **Three rules for any later rolling signer** go into `docs/KEY-ROLLING.md`:
  1. A roll and the send it comes with are one call that undoes itself.
  2. The signer never trusts a Safe or a hash it is handed.
  3. A signer that calls the Safe itself checks every key itself.

This file will say which was done, and the commit, when it is done.
