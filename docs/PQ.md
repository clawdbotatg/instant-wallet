# Post-quantum Instant Wallet (staging)

2026-12-10. **Not audited. Small money only.** It lives on the `pq` branch and at **pq.instantwallet.io**.
instantwallet.io doesn't have this code and nothing there changes.

## What pq.instantwallet.io is

The staging site for the next push (Austin, 12-09): instantwallet.io's code, plus the post-quantum upgrade. A
wallet made there is a plain Instant Wallet, the same as one made on instantwallet.io. When the upgrade is smooth
there, it goes to instantwallet.io and people with a wallet can upgrade it.

Before 12-09 (evening) the site made wallets that were post-quantum from the start, at another address. Those no
longer open here. To get into one, run the commit before the change on your own computer (`./run-local.sh --pq`).

## The upgrade

Settings → Post-quantum → **Upgrade**. The wallet stays: same address, same money. On that one network its owner,
the passkey's signer, is swapped for a signer that needs two signatures for every transaction:

1. **The passkey** (P-256), checked by Safe's audited passkey signer, as before.
2. **A leanSPHINCS key** (hashes only, 5,646-byte signatures), the Ethereum Foundation's scheme
   ([ethereum/lean-sphincs](https://github.com/ethereum/lean-sphincs)), checked by the PQ wedgie's contracts, byte
   for byte. The key is made from the passkey's PRF secret, so one Face ID gives both signatures.

The passkey signs the transaction's hash. The leanSPHINCS key signs that hash tied to the network and to the signer
contract (`slhHash`), so its signature is good nowhere else.

**Two Face IDs, one transaction.** The first makes the key and the new owner's first signature. The second is the
wallet's own signature on the change. The wallet's transaction does two things (`web/lib/safe/pq/upgrade.ts`):

1. `swapOwner(the passkey's signer → the both-keys signer)`
2. `checkNSignatures(a proof signed by the both-keys signer)`

**It can't lock the wallet.** If the new owner can't sign, step 2 fails, and so does the whole transaction: the
passkey's signer stays. `PQUpgrade.fork.t.sol` tries four bad proofs (a junk signature, another key, the old owner,
other bytes): nothing changes each time.

**Per network.** A Safe has its own owners on each network. The upgrade is offered on Ethereum only
(Austin, 12-09). Other networks keep the passkey's signer. The app asks each network who
the owner is (`readChain` in `web/lib/safe/state.ts`) and signs with both keys only where the wallet was upgraded.

**The address still comes from the passkey.** Nothing has to be remembered: a browser that never saw the upgrade
reads the owner's two keys from the contracts themselves (`BothSigner.curve` and `.slh`, `LeanKey.P` and `.root`),
works the owner's address out again from them, and only then takes it as this passkey's. No Face ID.

**Which wallets, for now.** One signature is enough, the passkey is a signer, no daily limit. Not yet: a daily limit
(small sends go by the passkey alone, past the new key), and a wallet that needs two signatures.

**Other signers: yellow** (Austin, 12-10). A wallet with a browser wallet, a wedgie or invited signers can upgrade
too. Only the passkey's signer is swapped; the others stay and still sign alone on plain keys. So the card says
"Post-quantum: **Partly**" with a yellow light, not green. A post-quantum wedgie as the other signer keeps it
green (`partly` in `upgrade.ts`).

## A post-quantum wedgie as a signer (12-10)

A wedgie running **PQ Safe Signer** ([wedgie-pqsafe](https://github.com/clawdbotatg/wedgie-pqsafe), from
wedgie.dev/pqsafe) can be added to a wallet here: Settings → Edit signers → the wedgie button → **Add it as a
signer**. A wedgie running Safe Signer is added the same way, as before: the wallet asks the wedgie which app it
runs and takes either.

- **Its owner is the address on its own screen.** The same `BothSigner` over the same `LeanKey` and verifier as the
  passkey's, with the wedgie's chip P-256 key and its leanSPHINCS key. The P-256 half is Safe's passkey signer made
  the wedgie's way (the precompile alone, no fallback). The wallet works the address out from the two keys
  (`pqWedgieOwner` in `lean.ts`) and takes the wedgie only if its own `pq_owner` is that address.
  `tools/pq-wedgie-check.mts` holds it against wedgie.dev's `pqaddr.ts`.
- **Adding it** is one `addOwnerWithThreshold`. The relay puts its three contracts out in the same transaction
  (`pqWedgie` in the relay's body). No daily limit comes with it, and recovery stays as it is.
- **"Needs 2 of 2"** is picked in the same sheet, or later in Edit signers. Then every transaction takes the
  passkey's two keys and the wedgie's two keys: four signatures, two of them post-quantum.
- **Signing.** Face ID signs, the transaction's page opens, and the wedgie signs there (`signingPQ` in `wedgie.ts`,
  the same messages wedgie.dev/pqsafe sends: the data, each call's clear-signing bundle, `pq_sign`). One green
  press, about 40 seconds: it signs twice and compares.
- **Found on chain.** A browser that never saw the wedgie reads the owner's two halves from the contracts and takes
  it as a post-quantum wedgie only if those keys make that address (`pqWedgieHere` in `state.ts`). Asked once.
- **The fee** counts post-quantum signatures: each is 5,646 bytes and about 0.3M gas (`PQMode` in `lib/pq.ts`).
- **Not yet:** signing a site's message with it (PQ Safe Signer has no message signing), the iPhone app (a
  computer only), a wallet with both a Safe Signer wedgie and a PQ one plugged in at once (one wedgie, one app).
  At 2 of 2, Upgrade and Update of the passkey's own signer are not offered (they are built for 1 signature):
  upgrade first, then add the wedgie.
- **Adding it at 2 of 2 is a risk:** nothing has made the wedgie sign before the wallet needs it. If it can't,
  the wallet waits for recovery (7 days). Safer: add it at 1 of 2, send once with it, then raise to 2.

```sh
cd web && npx tsx tools/pq-wedgie-check.mts <wedgie-dev>/src/safe
cd web && NEXT_PUBLIC_PQ=1 npx next build && WEDGIE_DEV=<wedgie-dev> node tools/pq-wedgie-e2e.mjs
```

The second is the real page in headless Chrome on an Ethereum fork with a virtual wedgie: wedgie-dev's RP2040 in
software running PQ Safe Signer with its software secure chip, over a serial port. Upgrade, add the wedgie at 2 of 2,
a send signed by both.

## Staying up to date

leanSPHINCS is under audit, and they put out new builds of the verifier. We follow each one (Austin, 12-10). A
wallet moves with one more owner swap: same wallet, same address, same two keys. Only the contracts that check the
key are new.

- **The red count on the gear.** A wallet upgraded on an older build gets a red 1 on the Settings button on Home.
- **Post-quantum is the first card in Settings.** It says "A newer check is out." and has a green **Update**.
- **Update** is the upgrade again, two Face IDs: `swapOwner(the old both-keys signer → the new one)`, then
  `checkNSignatures` by the new one. If the new one can't sign, nothing changes.
- **Until then the wallet works as before**, signing through the old verifier.

The builds, oldest first (`LEAN_CODES` in `web/lib/safe/pq/lean.ts`; a saved key's `v` is its number, none is 0):

| | lean-sphincs commit | compiler | verifier | since |
|---|---|---|---|---|
| 0 | `164608f` | solc 0.8.33 | `0xE8Af336614708DBd2fe73dA93c9ba06BDc8451c5` | 12-09 |
| 1 | `1758c48` | solc 0.8.39 | `0x141120F50842B1334d7237d300cc5Dd003eA28cD` | 12-10 |
| 2 | `28e21de` | solc 0.8.39 | `0x6B7E6C45BB2236fA469658c2bFF980841BE4a5Ec` | 12-12 |

Build 1 has the same source as build 0 but for the pragma line: they pinned the compiler to 0.8.39, which has 9
fewer known bugs than 0.8.33. wedgie-pq put it on Ethereum and Base (12-10).

Build 2 has one change (their #67): a signature whose WOTS+C digits don't sum to 340 is refused before the hash
chains run, not after. The same yes and no for every input; a refused call costs at most 61,698 gas, where it
could cost more than a good one before. Their build at `a6d1db6` (12-12) gives the same bytes. The same signature
is taken by all three builds (`test_one_signature_is_good_on_every_build`), so the signer in the page did not
change. **We put it on all five networks ourselves (12-12)**, through the deterministic deployer, before the site offers
it: Ethereum `0xa9be392a…b3f5`, Base `0xad889b02…c4a9`, Gnosis `0xacb2e419…f832`, Optimism `0x307cbbcd…45f8`,
Arbitrum `0x6a5b1dec…3869`. The code on each has our build's hash (`tools/pq-out-check.mts`), and the source is
verified on Etherscan and on Sourcify (exact match) for each, built from their repo at `28e21de`. Builds 0 and 1
are verified on both too (Ethereum, Base). No user pays for it. `Ensure`
(`0x2202c9a0748ba28f68eB4bFFae6bbF927670A35F`) is on the same five and verified on both too (12-12: it was on
Ethereum and Base, unverified; we put it on the other three). **wedgie-pq and wedgie.dev are still on build
1** (`tools/pq-wedgie-check.mts` fails until they move): a post-quantum wedgie keeps working, at its own address
on build 1, which the wallet finds from the wedgie's own screen address.

**A new build, step by step:** build `evm/src/LeanSphincs.sol` in their repo at their commit with their settings
(`forge build`); add the creation code as `LeanSphincsCodeN.sol` and `LEAN_CODE_N` in `codes.ts`; put it at the end
of `LEAN_CODES`; add it to `PQUpgrade.fork.t.sol`; tell the wedgie session the commit, so both land on one address.
**Then, before the site is deployed: we put the verifier on every network and verify it** (Austin, 12-12: "we
should deploy and verify everything first - NOT put the costs on the first user"). Send `32 zero bytes ‖ the
creation code` to the deterministic deployer on each (2.5M gas), verify the source from their repo on Etherscan and on Sourcify (`docs/VERIFY.md`), add the on-chain code hash to
`tools/pq-out-check.mts` and run it: it fails while any network is without the code or without the Etherscan
verification. A fee never
has the verifier in it (`relayCore.ts` quote); if one were ever missing the relay would put it out and pay.

**What leanSPHINCS is not.** Not a NIST standard, and not audited yet: their README says "under audit, may change,
do not use in production". It has a Lean 4 proof of its security (143 bits). A key is good for 340,000 signatures
(their "standard users" profile; the PQ wedgie uses the same). If their scheme changes, a wallet upgrades again:
one more owner swap.

## Still not post-quantum after an upgrade

- **Networks not upgraded**, and networks the wallet isn't on yet: there its first owner is the passkey's signer,
  for good (the address is made from it). Someone who breaks the passkey's key could set the wallet up on such a
  network and take what arrives there.
- **Allowances.** With the Allowance module on, a wallet given an allowance takes it with its own key, a normal one. The card says Partly (yellow).
- **Recovery addresses.** Curve keys. A recovery puts a new phone's plain passkey signer back as the owner.
- **Passkey sync** (iCloud, Google) may move the PRF secret with curve crypto. Not checked.
- **A passkey with no PRF** can't make the key: the site says so.

## A passkey made here before 12-09

Until 12-09 this site had its own passkeys. One of those is not in the list now, and can't sign here. Open
**pq.instantwallet.io/?old** and the site asks for those passkeys instead, until the tab is closed (`oldPasskeys` in
`web/lib/passkey.ts`). The banner says so. The wallet it opens is that passkey's plain Instant Wallet.

## What is shared with the real wallet, and what isn't

- **The same passkeys as instantwallet.io** (Austin, 12-09: "i want to use my real wallets and upgrade them").
  The staging site asks for instantwallet.io's passkeys (`passkeyDomain`), so a real wallet opens there and can be
  upgraded for real. A wallet upgraded on staging can't send on that network from instantwallet.io until this code
  is there too: use the staging site for it until then.
- **Its own relay key** (`NEXT_PUBLIC_RELAY`, a new address with its own money) and **its own keys in the store** (`KV_PREFIX=pq:`: the same database, no key shared). Set in the staging site's Vercel project, `instant-wallet-pq`.
- **Its own branch.** `pq` is never merged to `main` without Austin's word. `main` is merged into `pq`.

The upgrade is switched by one check, `isPQ()` (`web/lib/pq.ts`): the site's name starts with `pq.` or
`local.pq.`, or `NEXT_PUBLIC_PQ=1`. False everywhere else: no button, and the relay takes no post-quantum key.

## The parts

| Part | Where |
|---|---|
| The signer that needs both | wedgie-pq's `BothSigner`, byte for byte (`contracts/pq/BothSignerCode.sol`; the test pins its hash) |
| The leanSPHINCS check, one for every wallet | ethereum/lean-sphincs's verifier, as wedgie-pq deploys it: the newest build `contracts/pq/LeanSphincsCode2.sol`, then `LeanSphincsCode1.sol` and the first, `LeanSphincsCode.sol` (Staying up to date) |
| The key's own contract | wedgie-pq's `LeanKey`, byte for byte (`contracts/pq/LeanKeyCode.sol`; the test pins its hash) |
| Addresses, the deploys | `web/lib/safe/pq/lean.ts` |
| The upgrade, and the update to a newer build | `web/lib/safe/pq/upgrade.ts`, `web/components/safe/PQUpgrade.tsx` |
| The red count on the gear | `canUpdate` in `upgrade.ts`, `web/components/safe/SafeApp.tsx` |
| Which signer a network has | `web/lib/safe/state.ts` (`readChain`, `onChain`) |
| The scheme: keys, signatures, verify | `web/lib/safe/pq/leansphincs.ts` |
| The passkey's secret to a key | `web/lib/safe/pq/leanKeys.ts` |
| Signing off the main thread | `web/lib/safe/pq/client.ts`, `leanWorker.ts` |
| One Face ID, two signatures | `web/lib/safe/sign.ts` |
| The relay deploys the contracts | `web/app/api/safe/relay/route.ts` |

The key's contracts go out through the deterministic deployer (`0x4e59…956C`) in the same transaction as the
upgrade, before the wallet's own: the verifier (only if it isn't there yet), the key's `LeanKey` naming the
verifier, then `BothSigner` naming the passkey's signer and that `LeanKey`. The newest verifier
is at `0x6B7E6C45BB2236fA469658c2bFF980841BE4a5Ec` on every network: we put it on Ethereum, Base, Gnosis, Optimism
and Arbitrum (12-12), so no wallet pays for it. The one before (`0x141120F5…28cD`) is on Ethereum and Base:
wedgie-pq put it there (12-10). The relay still asks the network whether it is there (`verifierOut` in
`relayCore.ts`), only to set its own gas limit: a fee never has the verifier in it.

The key: `HKDF-SHA256(the passkey's PRF secret, "instant-wallet pq leansphincs v1")`, 32 bytes, is the scheme's
seed. Any device the passkey syncs to makes the same key. It is made again for each signature in a worker that is
closed after; it is never stored or shown. It is a new key: nothing the earlier signers made is used. The key signs
36 bytes: `slhHash`, then four zero bytes (`LeanKey` adds them).

## The same contracts as the PQ wedgie

From github.com/clawdbotatg/wedgie-pq: the first build at commit `f6c562b`, the newest at `d064015`.

| What | How it is theirs | Checked by |
|---|---|---|
| The verifier, first build | ethereum/lean-sphincs `evm/src/LeanSphincs.sol` at `164608f`, built in their repo with their settings. Our file is wedgie-pq's `LeanSphincsCode.sol`, not changed. | Its address is the live one. On a fork with no verifier, the code we put out has the live one's hash (`test_the_contracts_are_the_wedgies`) |
| The verifier, second build | The same file at `1758c48`, built the same way. The bytes are wedgie-pq's `LeanSphincsCode.sol` at `d064015`. | Our own build in their repo gives the same bytes; its hash and address are pinned (`test_the_newest_verifier_is_their_build_and_the_apps`); the code on Ethereum and Base has our build's hash (read 12-10) |
| The verifier, newest build | The same file at `28e21de`, built by us in their repo with their settings (12-12). Not from wedgie-pq yet: it has no build 2. | Rebuilding build 1 the same way gives its pinned hash, so the method is right. The new hash and address are pinned in the same test. |
| `LeanKey` | wedgie-pq's creation code. | Its hash is the one wedgie-pq's test pins. The wedgie's factory (`0xEAbF6564…2234`) gives the same address for the same key |
| `BothSigner` | wedgie-pq's creation code, not changed since 12-06. | Its hash is pinned |

One thing is not the same: the passkey's signer. It is Safe's in both, but this wallet's falls back to Daimo's
P-256 contract on a network with no precompile (the real wallet's setting) and the wedgie's doesn't. So for the
same two keys, the wallet's `BothSigner` is the same code at another address than the wedgie factory's.

Ours: `Ensure`, the step from the passkey's secret to the seed, the signer in the page, and the page.

## The signer in the page

`leansphincs.ts` is their scheme in TypeScript, written after their Python signer (`evm/sphincs.py`). There is no
signer of theirs to build for a browser yet. It gives their bytes:

```sh
cd web && node_modules/.bin/tsx tools/pq-lean-check.mts <a checkout of ethereum/lean-sphincs> [the wedgie's lsphost]
```

Their four test vectors: the same keys and signatures, byte for byte. A changed message, key, bit or length is
refused. With wedgie-pq's host signer (`cc -O2 -DLSP_HOST -o lsphost mp/lsp/lsp.c`): a random key and message, the
same bytes. Every signature is verified in the page, the way the contract does, before it leaves.

Every signature is made twice and compared, as the wedgie does (12-10, about 0.15 s more): a fault while a tree is
built can give a signature that verifies but makes a one-time key sign a second value.

## The wedgie-pq audit (12-10), for this wallet

The audit was of the wedgie's contracts. What it means here:

| Finding | Here |
|---|---|
| Decoy Safes from the factory's log (W-1) | Not ours. No factory, no logs: the address comes from the passkey, and the owner is worked out again from the keys (`findPQ`). |
| The key signs untagged messages | Fixed 12-10. The worker signs only a hash tied to a network and a both-keys signer (`Tie` in `client.ts`); it no longer takes 32 bytes as they are. The key is never an owner alone. |
| Two signatures under one one-time key (W-2) | The signer picks the least counter, verifies before a signature leaves, and since 12-10 signs twice and compares. |
| P-256 needs the precompile, no fallback (W-3) | Not ours. The passkey's signer falls back to Daimo's contract, the real wallet's setting. |
| `swapOwner` before the new owner has signed | Not ours. The same transaction checks the new owner's signature (`checkNSignatures`), for the upgrade and the update. |
| Other networks stay on the old owner (W-4) | True here too, and meant: see "Still not post-quantum". The old owner is the passkey's own signer, not a retired key. |
| Losing a key freezes the Safe | Less so here. The key is made from the passkey, so there is one thing to lose, and the wallet's recovery puts a plain passkey signer back. Tested on a fork 12-10 (`PQUpgrade.fork.t.sol`): the DAO's 7-day recovery puts a new passkey in, and the upgraded wallet can cancel one. Through the app too (`tools/pq-upgrade-e2e.mjs`, step 6): a new phone asks, the old one is told, after 7 days the new phone sends with its passkey alone and is offered the upgrade again. |

Round two (`round2/`), new findings:

| Finding | Here |
|---|---|
| Safe 1.3.0 doesn't tie a signed message to the Safe (B-1) | Confirmed on a fork 12-10: two 1.3.0 Safes with one both-keys owner take the same signature; two Instant Wallets don't (`PQUpgrade.fork.t.sol`). Every Instant Wallet is Safe 1.5.0. Since 12-10 the upgrade also reads the Safe's version and refuses one older than 1.4.1 (`newEnough` in `upgrade.ts`). |
| Never make the passkey's signer an owner again | The passkey's half is the plain Safe hash, so on a wallet that went back, old halves would count alone. The app has no way back on the same passkey. Recovery puts in a new passkey. Other networks have their own hashes. |
| Anyone can call `makePlain` with your key | Not ours. No plain keys, no logs read. |
| "It can't be copied out" is wrong for phone passkeys | True here: see "Passkey sync" above. The app doesn't claim it. |
| The factory's `seed` is the public half | Not ours. No factory. |
| One one-time key, two signatures | Tested by them on the wedgie's signer: 4,000 messages, none. Ours signs twice and compares. |

## Cost

Measured on a Base fork (`tools/pq-upgrade-e2e.mjs`, `PQUpgrade.fork.t.sol`, `PQBoth.fork.t.sol`):

| | gas | bytes |
|---|---|---|
| The check alone | 83,318 | |
| The upgrade | about 1.26M (the wallet's own part 0.97M) | 12,900 |
| A send after it | about 0.40M | 7,000 |
| An update to a newer build | about 0.70M | |
| A plain send | about 0.2M | |

Signing takes about 3 s on a laptop after the Face ID, nearly all of it making the key again (565,000 hashes); the
signature itself is 0.4 s.

## Check it

```sh
cd packages/foundry && BASE_RPC_URL=<an Alchemy URL> forge test --ffi --match-path 'test/safe/PQ*.fork.t.sol' -vv
cd web && NEXT_PUBLIC_PQ=1 npx next build && node tools/pq-upgrade-e2e.mjs
cd web && APP=https://pq.instantwallet.io node tools/pq-live.mjs    # real money, about $0.30
```

The first: `PQUpgrade` upgrades a plain wallet (same address, same money, the passkey alone refused after) and
tries the bad proofs; `PQBoth` checks the contracts are the wedgie's and that each key alone, another key and a
signature for another transaction or network are refused. The second: the real page in headless Chrome with a
virtual passkey: a plain wallet, a send, the upgrade in Settings, a send with both keys, signed out and in, a send.

## The site

Vercel project `instant-wallet-pq` (BuidlGuidl team). It doesn't deploy on push: from the `pq` branch,
`cd web && vercel deploy --prod`. Its relay is `0xa07C20D9403B5DfC70f44617abC4a40A6E719dF6` (the key is in the
project's env, with a local backup); it holds ETH on Base and Ethereum (checked 12-09: 0.026 ETH on Ethereum).
Networks: Base, Ethereum, Gnosis, Optimism, Arbitrum. Names, alerts and Deposit have no keys there, so they are off.

## On your own computer

`./run-local.sh --pq` from this branch: https://local.pq.instantwallet.io:8443, beside your normal copy. It uses
the pq.instantwallet.io passkeys.

## Later

- Wallets with more than the passkey: a wedgie, other signers, a daily limit (its Roles member must move too).
- Changing signers or turning on a daily limit after an upgrade: not tried.
- The signer is slow (about 200,000 hashes a second, plain TypeScript). A faster Keccak, or keeping the key's tree
  for the session, would cut the 3 s to well under one.
- The signer signing twice and comparing, as the wedgie does.

The October try (rolling SPHINCS- C11 keys) was taken out 12-11: anyone could roll its key
(`docs/PQ-ROLLING-KEY-FINDING.md`). `docs/PQ-HYBRID.md` is the record. The first signer
here (12-03 to 12-06) was SLH-DSA-SHA2-128s, checked by wedgie-pq's `SlhSigner`; the second (12-07 to 12-09) was
SPHINCS- C13, nconsigny/SPHINCS-'s.

## Fixed after the 12-04 review (`docs/REVIEW-mythos-20261204.md`)

- `BothSigner` answers no instead of reverting, and its second signature is tied to the network and the contract (finding 10; wedgie-pq's `BothSigner`, 12-06).
- Finding 6 (a missing post-quantum key silently gave a plain wallet at another address) is gone with the old
  model: a wallet's address now always comes from the passkey alone, and the key is read from the chain.
- A signature's key must be the wallet's (finding 7), and every signature is verified in the page before it leaves.
- The two signers deploy through `Ensure.sol`, so one deployed by someone else first no longer burns the send (finding 4).
- The relay takes a post-quantum key only on the staging site (its own setting), and then asks the bigger fee
  for the bigger send: a page can't get the bigger gas limit for a plain send's fee (finding 9).

Not fixed: recovery addresses and passkey sync are still curve keys (findings 1, 2). The page still trusts the
relay's fee and address (finding 8): the same server serves both, so a check in the page adds nothing.
