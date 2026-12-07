# Post-quantum Instant Wallet (test)

2026-12-03. **A test. Not audited. Small money only.** It lives on the `pq` branch and at
**pq.instantwallet.io**. instantwallet.io doesn't have this code and nothing there changes.

## What it is

The same wallet, but its signer needs two signatures for every transaction:

1. **The passkey** (P-256), checked by Safe's audited passkey signer. Its key never leaves the phone's chip.
2. **An SLH-DSA key** (NIST FIPS 205, SHA2-128s: hashes only), checked by `SlhSigner`, the contract the PQ wedgie
   uses ([wedgie-pq](https://github.com/clawdbotatg/wedgie-pq)). Its key is made from the passkey's PRF secret.

The passkey signs the transaction's hash. The SLH-DSA key signs that hash tied to the network and to the signer
contract (`slhHash`), so its signature is good nowhere else.

**12-06: one contract with the PQ wedgie.** The signer was this repo's own `BothSigner`; now it is wedgie-pq's. A
wallet made before 12-06 has the old signer and no longer opens here.

One Face ID gives both. Someone who breaks P-256 still needs the hash key. A page that steals the hash key still
needs a Face ID for every transaction.

## Kept apart from the real wallet

- **Its own passkeys.** A passkey belongs to the site it was made on. One made at pq.instantwallet.io is not an
  instantwallet.io passkey, so a test wallet can never be a real one.
- **Its own contracts.** Three small contracts per wallet, at addresses worked out from the keys. No factory, nothing
  shared with the real wallet's signers.
- **Its own relay key** (`NEXT_PUBLIC_RELAY`, a new address with its own money) and **its own keys in the store** (`KV_PREFIX=pq:`: the same database, no key shared). Set in the test site's Vercel project, `instant-wallet-pq`.
- **Its own branch.** `pq` is never merged to `main` without Austin's word.

Everything is switched by one check, `isPQ()` (`web/lib/pq.ts`): the site's name starts with `pq.` or
`local.pq.`, or `NEXT_PUBLIC_PQ=1`. False everywhere else.

## The parts

| Part | Where |
|---|---|
| The signer that needs both | wedgie-pq's `BothSigner`, byte for byte: the PQ wedgie's own (`contracts/pq/BothSignerCode.sol`; the test pins its hash) |
| The SLH-DSA check | wedgie-pq's `SlhSigner`, byte for byte (`contracts/pq/SlhSignerCode.sol`; the test pins its hash) |
| Keys, signatures, addresses | `web/lib/safe/pq/slh.ts` (`@noble/post-quantum`) |
| Signing off the main thread | `web/lib/safe/pq/client.ts`, `slhWorker.ts` |
| One Face ID, two signatures | `web/lib/safe/sign.ts` |
| The relay deploys the three contracts | `web/app/api/safe/relay/route.ts` |

The three contracts go out through the deterministic deployer (`0x4e59…956C`) in the wallet's first send on a
network: the passkey's signer, the `SlhSigner`, then `BothSigner` naming those two.

The key: `HKDF-SHA256(the passkey's PRF secret, "instant-wallet pq slh-dsa-sha2-128s v1")`, 48 bytes, into
SLH-DSA key generation. Any device the passkey syncs to makes the same key. The secret key is made for each
signature and zeroed after; it is never stored.

## Cost

Measured on a Base fork (`PQBoth.fork.t.sol`, `tools/pq-e2e.mjs`):

| | gas | bytes |
|---|---|---|
| A send | about 1.3M | 9,250 |
| A wallet's first send on a network | about 3.0M | 16,500 |

Real sends on Base with the first signer (12-03, through the test site's relay, `tools/pq-live.mjs`): the first send `0x4e62da58…5a48b7`
(2,528,089 gas, fee $0.05), a second `0x99086bf1…78b4af` (1,171,947 gas, fee $0.03). About 5 s from the tap to
Executed.

A plain passkey send is about 0.2M. On Base that is a cent or two. On Ethereum it follows gas: under a dollar on
a quiet day, several dollars in a spike. Signing takes about 1.5 s on a laptop after the Face ID.

## Check it

```sh
cd packages/foundry && BASE_RPC_URL=<an Alchemy URL> forge test --ffi --match-path test/safe/PQBoth.fork.t.sol -vv
cd web && NEXT_PUBLIC_PQ=1 npx next build && node tools/pq-e2e.mjs
cd web && APP=https://pq.instantwallet.io node tools/pq-live.mjs    # real money, about $0.15
```

The first: a wallet is made and sends; the passkey alone, the hash key alone, another hash key, and a signature for
another transaction are all refused; the app's addresses and codes are the contracts'. The second: the real page
in headless Chrome with a virtual passkey: create, two sends through the relay, sign out, sign in, send.

## The site

Vercel project `instant-wallet-pq` (BuidlGuidl team). It doesn't deploy on push: from the `pq` branch,
`cd web && vercel deploy --prod`. Its relay is `0xa07C20D9403B5DfC70f44617abC4a40A6E719dF6` (the key is in the
project's env and in `~/.instant-wallet-pq-relay.key` on Austin's Mac); it holds a little ETH on Base only.
Networks: Base, Ethereum, Gnosis, Optimism, Arbitrum. Names, alerts and Deposit have no keys there, so they are off.

## On your own computer

`./run-local.sh --pq` from this branch: https://local.pq.instantwallet.io:8443, beside your normal copy. It uses
the pq.instantwallet.io passkeys.

## Not post-quantum yet

- **Any other signer.** A wedgie, a browser wallet or an invited passkey added to the wallet is a curve key. If it
  can sign alone, the wallet is only as strong as it.
- **Recovery addresses.** Curve keys. A forged recovery still waits 7 days and the owner can cancel it.
- **The daily limit** works (it asks the same signer), not yet tried on the test site.
- **Passkey sync** (iCloud, Google) may move the PRF secret with curve crypto. Not checked.
- **A passkey with no PRF** can't make the key: the site says so.
- Not timed on a phone yet, and not tried with a real passkey (only Chrome's virtual one).

## Later

- SLH-DSA-SHA2-128-24 (a NIST draft set, 3,856-byte signatures, about 142K gas in
  [nconsigny/SPHINCS-](https://github.com/nconsigny/SPHINCS-)): about five times cheaper. `BothSigner` takes any
  second signer, so it is a small change.
- The PQ wedgie as a signer.

The October try (rolling SPHINCS- keys) is in `docs/PQ-HYBRID.md` and the `/pq` lab page. This replaces it.

## Fixed after the 12-04 review (`docs/REVIEW-mythos-20261204.md`)

- `BothSigner` answers no instead of reverting, and its SLH-DSA signature is tied to the network and the contract (finding 10; wedgie-pq's `BothSigner`, 12-06).
- A missing SLH-DSA key is an error on the test site, never a plain passkey wallet (finding 6).
- Each signature is checked before it leaves, and its key must be the wallet's (finding 7).
- The two signers deploy through `Ensure.sol`, so one deployed by someone else first no longer burns the send (finding 4).
- The relay's own setting says a send is post-quantum, not a header from the page (finding 9).

Not fixed: recovery addresses and passkey sync are still curve keys (findings 1, 2). The page still trusts the
relay's fee and address (finding 8): the same server serves both, so a check in the page adds nothing.
