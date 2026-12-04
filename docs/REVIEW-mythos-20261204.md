Review, 2026-12-04, by Claude Mythos 5.2 (reading only, nothing run). Two requests: SlhSigner.sol alone, then the hybrid wallet code. Cost $4.03.

Checked after, by hand: finding 3 of part 2 is Low (the old gas key was keccak256("instant-wallet/gas/" || prf), a hash, and under another passkey domain). Finding 5 is Info (run-local.sh makes its own mkcert certificate on each machine).

# Part 1: SlhSigner.sol (the SLH-DSA check)

**NO FORGERY FOUND, other issues: by reading alone, the verifier matches FIPS 205 for both parameter sets, and I found no input that returns true without the key and no valid signature that is rejected; the remaining issues concern what a signature is bound to.**

## Findings

### 1. The signature is bound only to the 32-byte hash — Medium on Safe 1.3.0 with a shared key, otherwise Info
**Lines:** 21–28, 31, 53–57.

**What is wrong:** The signed message is `00 00 || hash`. It contains no chain id, no `address(this)` and no `msg.sender`, so all binding to a Safe and chain must come from the caller's hash.
- **Transactions:** fine. The Safe tx hash includes chain id and Safe address from 1.3.0 on.
- **Messages on 1.4.1 / 1.5.0:** fine. The Safe passes its own wrapped message data or hash.
- **Messages on Safe 1.3.0:** not bound. The 1.3.0 CompatibilityFallbackHandler calls `checkSignatures(messageHash, _data, sigs)` with the raw `_data`, and the Safe forwards that raw `_data` to a contract owner. Line 27 then verifies over `keccak256(_data)`, which names neither Safe nor chain. This is from my memory of the 1.3.0 source; confirm it on the deployed handler.

**Exploit:**
1. Safe A and Safe B are both 1.3.0 (or the same Safe address on mainnet and Base) and both are controlled by this key.
2. The key holder signs a digest D for Safe A whose struct does not name the owner. As far as I recall, Permit2 `PermitSingle` and CoW orders are like this.
3. Anyone calls `SafeB.isValidSignature(D, sigs)` with the same signature. SlhSigner receives `abi.encode(D)`, computes the same keccak, and returns the magic value.
4. Safe B now has the same allowance or order that was only intended for Safe A.

**Fix:**
- Now: use one key per Safe per chain, and keep Safes on 1.4.1 or later with the matching handler.
- In a redeploy: sign `keccak256(abi.encode(block.chainid, address(this), msg.sender, hash))`, or carry those values in the FIPS 205 context string.

### 2. Empty context, and the legacy overload trusts the caller's `data` — Low
**Lines:** 26–27, 56–57.

**What is wrong:**
- Any pure, empty-context signature by this key over any 32 bytes is a Safe approval of those 32 bytes.
- The bytes overload authenticates `keccak256(data)` for whatever `data` the caller supplies. On Safe 1.3.0 and 1.4.1, `checkNSignatures(dataHash, data, …)` is public and does not tie `data` to `dataHash`.

**Concrete cases:**
- A device "sign message" or challenge-response feature that signs an attacker-chosen 32 bytes yields a valid signature for that value used as a Safe tx hash.
- A module that calls `checkSignatures(h, "", sigs)` makes line 27 check `keccak256("")` = `0xc5d2…a470`. One signature over that constant approves every `h` in that module.
- On Safe 1.3.0, a legacy-1271 "message" whose `_data` is the 66-byte `0x1901 || domainSeparator || structHash` of a Safe transaction produces a signature that is also valid for `execTransaction`.

**Fix:**
- Now: the signing tool must rebuild the Safe tx hash from displayed fields, refuse to sign raw 32-byte input, and the key must be used for nothing else.
- In a redeploy: use a non-empty context string.

### 3. A wrong key, flag or signing mode can only be fixed by an owner swap — Info
**Lines:** 9–18.

**What is wrong:** The constructor does not validate the key, and nothing can be changed afterwards.

**Failing input:** If seed and root are swapped, `fast` is wrong, or the signer uses HashSLH-DSA, the internal interface without the `00 00` prefix, or a pre-FIPS library version, every signature is rejected. If this owner is needed for threshold, funds are stuck.

**Fix:** Before relying on an instance, `eth_call` `verify` with one real signature from each signer (noble and the device).

### 4. Out of gas produces a revert, and gas use is large — Info
**Lines:** 58–168 (no early exit); 137–141 (chain length depends on the message).

**What is wrong:** Nothing unsafe. A failed precompile call latches `ok` to 0, and the Safe treats both false and revert as invalid.

**Gas (my estimate, not measured):** about 0.6M for 128s and 1.7M for 128f in execution, with a hard ceiling near 1.1M and 3.3M, plus calldata. On Base, add the L1 data fee for 7.8 or 17 kB of incompressible bytes.

**Fix:** None needed; leave headroom on the gas limit.

### 5. A 16-byte read past the end of `sig` — Info
**Lines:** 154 and 157, at the last layer's last path node.

**What is wrong:** Nothing exploitable. The extra bytes land at `buf+118..134` or are overwritten by line 158, and are never hashed.

**Fix:** None needed.

## Steps 2–4: checked, no finding

- **Memory layout:** No overlaps.
  - `buf` is 160 bytes, highest write at +134.
  - `big` is 704 bytes, highest write at +662.
  - `tmp` is 256 bytes, highest access at +193.
  - The free pointer is advanced at line 44.
- **Dirty memory:** Every hashed byte is written explicitly (lines 45–48, 53–57, 60). Leftover memory from `keccak256(data)` on line 27 is harmless.
- **Scratch space:** Memory at 0 is read immediately after each call.
- **Address writes:** Each one zeroes `+86..96` and is always done before the data write.
- **In/out overlap:** Lines 58 and 139 overlap input and output, which is safe for a precompile.
- **Signature length:** The exact check on line 34 gives 7,856 and 17,088. There is no trailing-byte slack.
- **Loop bounds:** All are constants or masked digest bits. None come from the signature.
- **`ok` accumulation:** It stays in {0,1}, and a failed or empty call cannot become success.
- **Compiler reordering:** I see no ordering hazard. The solc 0.8.28 bugs I recall concern storage arrays and transient storage, neither of which is used here.
- **EIP-1271:** Selectors and magic values are correct (`0x1626ba7e`, `0x20c13b0b`). Bad length returns `0xffffffff`; bad ABI encoding reverts.
- **Malleability:** A third party would need second preimages on 128-bit tweaked hashes. The key holder can produce many signatures for one hash, which is harmless for a Safe because of the nonce.

## FIPS 205 conformance

| Step | Lines | Result |
|---|---|---|
| Signature length, both parameter sets | 33–34 | matches |
| PK.seed plus 48 zero bytes | 45–48 | matches |
| M' = 00, 00, M | 56–57 | matches |
| H_msg inner SHA-256 (82 bytes) | 53–59 | matches |
| MGF1, counters 0 and 1, 68-byte input | 60–65 | matches |
| md length 21 / 25 | 71 | matches |
| Tree index: 7 / 8 bytes, mask 54 / 63 bits | 72–74 | matches |
| Leaf index: 2 / 1 bytes, mask 9 / 3 bits | 75 | matches |
| ADRSc: layer 1, tree 8, type 1, 12 bytes | 78, 84–85, 122–123 | matches (the compressed tree field is 8 bytes, not 12) |
| FORS indices, MSB first | 87–88 | matches |
| FORS leaf F: type 3, keypair, height 0, index i·2^a+idx | 89–94 | matches |
| FORS climb H: height j+1, index halved, order by bit j | 96–112 | matches |
| FORS roots T_k: type 4, keypair kept | 85, 113, 115–117 | matches |
| WOTS digits, w=16 | 130 | matches |
| Checksum and its 4-bit shift, 3 digits | 131, 133 | matches |
| Chain F: type 0, chain i, hash address dg..14 | 134–141 | matches |
| WOTS public key T_len: type 1, 646 bytes | 123, 142, 144–146 | matches |
| XMSS climb: type 2, keypair word 0, height j+1, index leaf>>(j+1) | 148–164 | matches |
| Hypertree: layer byte, leaf = tree mod 2^h', tree >> h' | 121–122, 165–166 | matches |
| Signature layout offsets | 79, 95, 111, 135, 147, 163 | matches |
| Compare with PK.root, 16 bytes | 168 | matches |

## Not checkable by reading

I only read this text and ran nothing.

- **Deployed bytecode equals this source.** Run it on a fork against signatures over 32-byte messages (pure, empty context) from two independent FIPS 205 implementations, for both parameter sets.
- **Optimizer left every `mstore` in place.** The same vectors settle this. Add negatives: flip one byte in each region (R, each FORS secret and path node, each WOTS element, each layer's path), try lengths ±1 and ±16, and run under low gas. None may return the magic value.
- **Edge coverage.** Include vectors with tree index ≥ 2^32, leaf ≥ 256 (128s), WOTS digits 0 and 15, and the non-byte-aligned FORS indices of 128f.
- **noble version and device mode.** One real signature from each, verified by `eth_call`.
- **On-chain `pkSeed` / `pkRoot` are bytes 0–15 / 16–31 of the intended public key.** Read the getters.
- **Safe and fallback-handler versions of every Safe using this signer.** This decides finding 1.
- **Gas.** Measure on a fork across many random hashes.
# Part 2: the hybrid wallet (BothSigner, key derivation, relay)

**Verdict:** I found no way in the shown code to pass `BothSigner` with one signature or to put different code at the bound addresses, but the post-quantum claim is not yet established and this is not ready for more than test money. (I only read this text; I ran nothing.)

## Findings

**1. Curve-key authorities over the Safe bypass BothSigner entirely — High (Critical if any is enabled by default)**
- Where: `docs/PQ.md` 89–91; `send.ts` 138–141; setup code in `core.ts` (not shown).
- Wrong: BothSigner only guards the owner path. A recovery module with curve-key recovery addresses, an extra owner that meets the threshold, a Roles member or module owner that is an EOA, or a relayer allowance the relay EOA can pull all act without it.
- Attack: Shor on a recovery address's public key, start recovery, wait 7 days, swap the owner, drain. The owner must notice and cancel every time, and the attacker can repeat for only gas.
- Fix: on the PQ site refuse to enable recovery or add owners unless they are BothSigner-class. Assert in the setup builder that owners = [BothSigner], threshold = 1, and no module is enabled whose authority is a curve key.

**2. The SLH-DSA key is only as post-quantum as the custody of the PRF secret — High (design)**
- Where: `passkey.ts` 35, 182, 224; `slh.ts` 28–34; `docs/PQ.md` 93.
- Wrong: the PRF secret sits beside the P-256 key in the same vault. Passkey sync, as far as I know, wraps it with curve-based device and escrow keys. For roaming or QR/hybrid authenticators the CTAP hmac-secret output is encrypted under a P-256 ECDH key agreement. The salt is fixed, so the output never changes and the key cannot be rotated without moving the wallet.
- Attack: an adversary holding sync ciphertext (the provider, or a recorded and later-broken TLS session) or recorded CTAP/hybrid traffic recovers the PRF secret with Shor, derives the SLH key, forges P-256, and drains.
- Fix: none in code. State that the hybrid protects only against a chain-only quantum attacker. For real money, offer a second factor not derived from the passkey (the PQ wedgie) and require device-bound, platform-only authenticators.

**3. PRF salt is shared with the old "gas key" — Critical if either condition below fails, otherwise Low**
- Where: `passkey.ts` 31, 35; `slh.ts` 25, 30.
- Sound part: HKDF-SHA256 with a distinct `info` is good separation from other HKDF or hash derivations of the same PRF output. The 48 bytes map correctly to SK.seed, SK.prf, PK.seed.
- Safe only if: (a) no code that ever ran under this RP ID used the raw PRF output (or an invertible function of it) as a secp256k1 key; and (b) the PRF output was never stored, logged or sent.
- Attack if (a) fails: Shor on the gas key's public key gives the PRF output, then HKDF gives the SLH secret key. If the gas key was `keccak/HKDF(prf, other info)` or a hardened BIP-32 child, it is safe.
- Fix: use a dedicated PRF salt before any real wallet exists (this changes addresses):
  ```ts
  const PQ_SALT = toBytes(keccak256(toBytes("instant-wallet pq slh-dsa v1")));
  // PQ site: extensions: { prf: { eval: { first: PQ_SALT } } }
  ```
- Grep (all history, `git log -S`): `prf`, `PRF_SALT`, `gas key`, `privateKeyToAccount`, `secp256k1`, `HDKey`, `signDigest(`, `assertChallengePrf(`, `prfSecond`, `setItem(`, `JSON.stringify(` on any object carrying `prf`, `console.`, analytics/Sentry.

**4. First-send deploy race burns nearly the whole gas limit — High for the relay on public-mempool chains, Medium on L2s; no user-fund loss**
- Where: `route.ts` 151–158, 171–178, 287; `slh.ts` 67–71.
- Wrong: the code check (153) and inclusion are not atomic. A CREATE2 to an address that now has code consumes all forwarded gas, the Arachnid deployer reverts, and `allowFailure: false` reverts the batch. Safe's `createProxyWithNonce` has the same issue.
- Attack: watch the relay's pending first send (or be the user), deploy only the tiny BothSigner for those two addresses first (about 150k gas, my estimate). The relay loses about 97% of roughly 3.3M gas (about 20x the attacker's cost), and the victim's wallet is marked `reverted(..., fresh)`. A user can loop this with software keys.
- Fix: route deploys through an idempotent helper (addresses unchanged, still created by the Arachnid deployer), and do the same for the Safe deploy:
  ```solidity
  function ensure(bytes calldata init) external {
      address a = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), DEPLOYER, bytes32(0), keccak256(init))))));
      if (a.code.length == 0) { (bool ok,) = DEPLOYER.call(abi.encodePacked(bytes32(0), init)); require(ok); }
  }
  ```
  Use private submission on Ethereum.

**5. The local copy shares the RP ID — High if its TLS private key is distributed, otherwise Info**
- Where: `passkey.ts` 74; `pq.ts` 7; `docs/PQ.md` 84–85.
- Wrong: `local.pq.instantwallet.io:8443` may claim RP ID `pq.instantwallet.io` (ports are ignored, subdomains are allowed).
- Attack: if `run-local.sh` ships a publicly trusted certificate and key for that name, a network attacker serves that origin, and one Face ID yields a P-256 signature over the attacker's hash plus the PRF output.
- Fix: use a per-machine local CA (mkcert), never a shared key. Audit every name under `pq.instantwallet.io` for takeover.

**6. Missing `pq` silently downgrades to a P-256-only wallet — Medium**
- Where: `slh.ts` 44, 61; `passkey.ts` 152; `route.ts` 150, 155.
- Wrong: `ownerOf(x, y, undefined)` returns the plain signer. `pqKeyOf` turns a malformed stored value into `undefined`. The cached passkey at `passkey.ts` 152 is not validated.
- Attack: any path that loses `pq` (a storage bug or tampered storage) shows the user the plain Safe address, and deposits there fall to Shor alone.
- Fix: `if (isPQ() && !pq) throw new Error("post-quantum key missing")` in `ownerOf`'s callers; on the PQ relay reject `burner` without a valid `pq`.

**7. The key derived at signing is never compared with the wallet's key — Medium (stuck funds)**
- Where: `sign.ts` 31 (discards `pq`); `passkey.ts` 198–200; `docs/PQ.md` 95.
- Wrong: nothing checks that the PRF output is the same at create and at get, across synced devices, or across providers. It has only been tried with Chrome's virtual authenticator.
- Attack/failure: if the PRF output differs, the wallet shows a different empty address or the funds are unspendable, and the only way out is curve-key recovery.
- Fix: return `pq` from signing and throw unless it equals `account.pq`. In the worker, `verify(sig, hash, publicKey)` before posting. At creation, do one assertion and compare before showing an address. Test iCloud, Google, 1Password and hybrid on real devices.

**8. Fee amount and relayer address come from the server unchecked — Medium**
- Where: `send.ts` 138–148, 215–221, 263.
- Wrong: `feeCall` uses `q.relayer` and `q.feeUsdc/feeEth` as given, and the passkey prompt shows only a hash.
- Attack: a lying relay quotes fee = balance, or names another address. `feeAllowanceCalls` gives that address a standing daily allowance.
- Fix: pin the relayer (`NEXT_PUBLIC_RELAY`) and cap the fee against a locally read gas price times the kind's budget.

**9. Relay limits are not rescaled for PQ sends — Medium**
- Where: `route.ts` 35, 237, 264, 269, 272, 287; `pq.ts` 12, 19–26.
- Each reverted send now costs the relay at least 1.2M gas (the signature check runs first) instead of about 0.2M. Loss caps and `admit` were tuned for plain sends.
- `x-iw-pq` is client-set and raises the gas cap for any request, including `claim` and non-PQ sends. Derive it from the body or the owner's code instead.
- `pqBytes` is never used in the route. Whether `l1Owed`/`L1_ALLOWANCE` charge the real L1 fee for 9–16 KB of incompressible data is in files not shown.
- I see no new theft path for users. The relay can refuse, delay, or execute a signed transaction later (finding 12).

**10. BothSigner fails by revert and bubbles callee revert data — Low (hardening)**
- Where: `BothSigner.sol` 28–30.
- Wrong: a caller that ignores call success and reads the first 4 bytes of return data would depend on the sub-signers never reverting with chosen data. I found no such path.
- Fix:
  ```solidity
  function _ok(address s, bytes32 h, bytes memory sig) private view returns (bool) {
      if (s.code.length == 0) return false;
      (bool ok, bytes memory r) = s.staticcall(abi.encodeWithSelector(MAGIC, h, sig));
      return ok && r.length == 32 && bytes32(r) == bytes32(MAGIC);
  }
  ```

**11. Secret wiping is weaker than the comments say — Low**
- Where: `client.ts` 22, 27, 31; `sign.ts` 27–31; `passkey.ts` 83, 202, 289, 307; `slhWorker.ts` 11–13.
- `prf.slice()` transfers a copy, so the original stays in the main thread unwiped. It is also returned to callers in `NewPasskey` and `recoverKeys`.
- `secretKey` is not wiped if `slhSign` throws.
- HKDF's PRK and noble's internal copies are not wiped. Small typed arrays can be moved by the garbage collector. Terminating the worker is the real protection.
- Fix: transfer the original buffer, zero it in `finally`, wipe `secretKey` in `finally`, and stop returning `prf` from passkey.ts APIs.
- I saw no logging or storing of the PRF output in the shown files (`passkey.ts` 158 correctly omits it).

**12. Signed Safe transactions never expire — Low**
- Where: `send.ts` 211, 220; `route.ts` 282.
- A send the relay refused stays executable by anyone who saw the body until that nonce is used. Add a deadline or burn the nonce on failure.

**13. Signing mode — Info**
- Where: `slh.ts` 39.
- With no options the mode is the pinned noble version's default; older releases were deterministic, so check the lockfile. Either mode verifies.
- The 2^64 signature limit is irrelevant at one Face ID per signature.
- Hedging does not stop fault "grafting" attacks; verify-after-sign (finding 7) does.
- Pure mode with empty context matches `SlhSigner` line 51–57, and the hash is the same `safeTxHash`/`moduleTxHash` given to the passkey.

**14. BothSigner: no bypass found — Info**
- Where: `BothSigner.sol` 27–32.
- Malformed `abi.decode` input reverts. Aliased or padded encodings do not help an attacker.
- A signer with no code returns empty data and the decoder reverts. Return data under 32 bytes or with dirty low bytes also reverts.
- All calls are STATICCALL and there is no state, so reentrancy does not apply. Oversized input only costs the sender.
- Safe 1.5.0 (from memory of its source): for v=0, a revert or a non-magic value reverts `execTransaction`. The nonce is not consumed and the executor pays.

**15. Address binding holds in the shown code — Info**
- Where: `slh.ts` 46–57, 64–72; `route.ts` 163–165.
- Init code includes both keys and salt 0, so anyone can deploy but only identical code. Deploying BothSigner early is harmless.
- When the Safe exists, the relay does not tie `burner` to it and will deploy any triple the client pays for.
- A lying client can only hurt the relay (finding 4). A lying page can do anything.
- Whether the Safe address binds the owner depends on `core.ts`.

**16. Smaller items — Low/Info**
- Pin `BOTH_CODE`/`SLH_CODE` to compiler output in CI and never change them.
- Remove `assertChallengePrf` (`passkey.ts` 311–323) and the `/pq` lab page from the production build.
- `route.ts` 267 and 330 fall back to `e.message`, which can print the RPC key.
- `route.ts` 226 trusts `x-forwarded-for`.
- SHA2-128s is NIST category 1.
- `docs/PQ.md` 14–15: one Face ID on a bad page signs one arbitrary transaction, which is enough to drain.

## Not post-quantum yet

Breaks the hybrid:
- Recovery addresses, extra owners, wedgie or browser-wallet keys, and any Roles member or module owner that is a curve key.
- Passkey sync and CTAP/hybrid transport of the PRF secret.
- Any raw use of the PRF output as a curve key.
- A Safe setup that does not bind the owner into the address (unverified).
- ERC-20 approvals from the Safe to curve-key spenders.

Out of scope but worth stating:
- A real-time forged TLS certificate (or a hosting, DNS or npm compromise) serves a page that needs one Face ID.
- The relay key is secp256k1, so its own funds can be taken.
- Claim cards are curve keys.
- Chain consensus and sequencer keys, bridges, and token admin keys.
- Recorded relay traffic holds no secrets, only replayable unexecuted transactions.

## Could not check

- **Safe setup:** `web/lib/safe/core.ts` (`safeAddress`, `deploySafeCall`, `signerAddress`, `deploySignerCall`, `feeAllowanceCalls`, `execData`). Need: initializer inside the CREATE2 salt, owners/threshold/modules/fallback handler/setup delegatecall, and the P-256 verifiers value.
- **RP ID:** `passkeyDomain` in `web/lib/webauthn.ts` and `run-local.sh` (certificate source). Add a unit test that `pq.` never maps to `instantwallet.io`.
- **PRF handling elsewhere:** `state.ts`, callers of `createPasskey`/`recoverKeys`, and git history for the gas key.
- **Relay internals:** `lib/local.ts` (`nodeOf` must never honour a client-supplied RPC on the hosted relay), `relayCore.ts` (`quote`, `L1_ALLOWANCE`), `l1fee.ts` (`MAX_DATA`, `l1Owed`), `relayGuard.ts`.
- **Bytecode:** `codes.ts` against forge artifacts; `PQBoth.fork.t.sol` settles it.
- **Library and contract sources:** the `@noble/post-quantum` lockfile version (argument order, default mode); Safe 1.5.0 `checkNSignatures`; Zodiac Roles' handling of a reverting EIP-1271 signer.
- **Missing tests:** a fork test that front-runs each deploy, and real-device PRF equality tests.