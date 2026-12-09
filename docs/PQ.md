# Post-quantum Instant Wallet (test)

2026-12-03. **A test. Not audited. Small money only.** It lives on the `pq` branch and at
**pq.instantwallet.io**. instantwallet.io doesn't have this code and nothing there changes.

## What it is

The same wallet, but its signer needs two signatures for every transaction:

1. **The passkey** (P-256), checked by Safe's audited passkey signer. Its key never leaves the phone's chip.
2. **A leanSPHINCS key** (hashes only, 5,646-byte signatures), the Ethereum Foundation's scheme
   ([ethereum/lean-sphincs](https://github.com/ethereum/lean-sphincs)). It is checked by the PQ wedgie's contracts,
   byte for byte. Its key is made from the passkey's PRF secret.

The passkey signs the transaction's hash. The leanSPHINCS key signs that hash tied to the network and to the signer
contract (`slhHash`), so its signature is good nowhere else.

**12-09: leanSPHINCS in place of SPHINCS- C13 (Austin: move to it tonight, on the wedgie's contracts).** A wallet
made here before 12-09 has the old signer and no longer opens. To get into one, run the commit before this change
on your own computer (`./run-local.sh --pq`).

**What leanSPHINCS is not.** Not a NIST standard, and not audited yet: their README says "under audit, may change,
do not use in production". It has a Lean 4 proof of its security (143 bits). A key is good for 340,000 signatures
(their "standard users" profile; the PQ wedgie uses the same). If their scheme changes, this wallet's key and
address change with it.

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
| The signer that needs both | wedgie-pq's `BothSigner`, byte for byte (`contracts/pq/BothSignerCode.sol`; the test pins its hash) |
| The leanSPHINCS check, one for every wallet | ethereum/lean-sphincs's verifier, as wedgie-pq deploys it (`contracts/pq/LeanSphincsCode.sol`) |
| The key's own contract | wedgie-pq's `LeanKey`, byte for byte (`contracts/pq/LeanKeyCode.sol`; the test pins its hash) |
| Addresses, the deploys | `web/lib/safe/pq/lean.ts` |
| The scheme: keys, signatures, verify | `web/lib/safe/pq/leansphincs.ts` |
| The passkey's secret to a key | `web/lib/safe/pq/leanKeys.ts` |
| Signing off the main thread | `web/lib/safe/pq/client.ts`, `leanWorker.ts` |
| One Face ID, two signatures | `web/lib/safe/sign.ts` |
| The relay deploys the contracts | `web/app/api/safe/relay/route.ts` |

The contracts go out through the deterministic deployer (`0x4e59…956C`) in the wallet's first send on a
network: the passkey's signer, the verifier (only if it isn't there yet), the key's `LeanKey` naming the verifier,
then `BothSigner` naming the passkey's signer and that `LeanKey`. The verifier is at
`0xE8Af336614708DBd2fe73dA93c9ba06BDc8451c5` on every network. wedgie-pq put it on Ethereum and Base (12-09); on
Gnosis, Optimism and Arbitrum the first wallet to send puts it there (2.5M gas more, once).

The key: `HKDF-SHA256(the passkey's PRF secret, "instant-wallet pq leansphincs v1")`, 32 bytes, is the scheme's
seed. Any device the passkey syncs to makes the same key. It is made again for each signature in a worker that is
closed after; it is never stored or shown. It is a new key: nothing the earlier signers made is used. The key signs
36 bytes: `slhHash`, then four zero bytes (`LeanKey` adds them).

## The same contracts as the PQ wedgie

From github.com/clawdbotatg/wedgie-pq at commit `f6c562b`.

| What | How it is theirs | Checked by |
|---|---|---|
| The verifier | ethereum/lean-sphincs `evm/src/LeanSphincs.sol` at `164608f`, built in their repo with their settings. Our file is wedgie-pq's `LeanSphincsCode.sol`, not changed. | Its address is the live one. On a fork with no verifier, the code we put out has the live one's hash (`test_the_contracts_are_the_wedgies`) |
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

Not done: wedgie-dev's review says a fault while a tree is built can give a signature that verifies but makes a
one-time key sign a second value. The wedgie signs twice and compares. The page doesn't.

## Cost

Measured on a Base fork (`PQBoth.fork.t.sol`, `tools/pq-e2e.mjs`):

| | gas | bytes |
|---|---|---|
| The check alone | 83,318 | |
| A send | about 0.40M | 7,000 |
| A wallet's first send on a network | about 1.7M (4.4M where the verifier isn't out yet) | 13,200 |

Real ones on Base, 12-09, through pq.instantwallet.io (`tools/pq-live.mjs`): `0x379dd06b…dc9754` (first, 1,655,600
gas, fee $0.03) and `0x7ac3702d…8d9a6f` (367,119 gas, $0.01), 6 s from the tap.

With SPHINCS- C13 (12-07 to 12-09) a send was about 0.37M gas and 5,100 bytes. With SLH-DSA (before 12-07) about
1.3M and 9,250 bytes.

A plain passkey send is about 0.2M. Signing takes about 3 s on a laptop after the Face ID, nearly all of it making
the key again (565,000 hashes); the signature itself is 0.4 s. A send is about 4 s from the tap in headless Chrome.

## Check it

```sh
cd packages/foundry && BASE_RPC_URL=<an Alchemy URL> forge test --ffi --match-path test/safe/PQBoth.fork.t.sol -vv
cd web && NEXT_PUBLIC_PQ=1 npx next build && node tools/pq-e2e.mjs
cd web && APP=https://pq.instantwallet.io node tools/pq-live.mjs    # real money, about $0.15
```

The first: a wallet is made and sends; the passkey alone, the hash key alone, another hash key, and a signature for
another transaction are all refused; the app's addresses and codes are the contracts'; the verifier and `LeanKey`
are the wedgie's, and the live verifier on Base takes the page's signature. The second: the real page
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

- The PQ wedgie as a signer.
- The signer is slow (about 200,000 hashes a second, plain TypeScript). A faster Keccak, or keeping the key's tree
  for the session, would cut the 3 s to well under one.
- The signer signing twice and comparing, as the wedgie does.

The October try (rolling SPHINCS- C11 keys) is in `docs/PQ-HYBRID.md` and the `/pq` lab page. The first signer
here (12-03 to 12-06) was SLH-DSA-SHA2-128s, checked by wedgie-pq's `SlhSigner`; the second (12-07 to 12-09) was
SPHINCS- C13, nconsigny/SPHINCS-'s.

## Fixed after the 12-04 review (`docs/REVIEW-mythos-20261204.md`)

- `BothSigner` answers no instead of reverting, and its second signature is tied to the network and the contract (finding 10; wedgie-pq's `BothSigner`, 12-06).
- A missing post-quantum key is an error on the test site, never a plain passkey wallet (finding 6).
- A signature's key must be the wallet's (finding 7), and every signature is verified in the page before it leaves.
- The two signers deploy through `Ensure.sol`, so one deployed by someone else first no longer burns the send (finding 4).
- The relay's own setting says a send is post-quantum, not a header from the page (finding 9).

Not fixed: recovery addresses and passkey sync are still curve keys (findings 1, 2). The page still trusts the
relay's fee and address (finding 8): the same server serves both, so a check in the page adds nothing.
