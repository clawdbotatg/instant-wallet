# Post-quantum Instant Wallet (test)

2026-12-03. **A test. Not audited. Small money only.** It lives on the `pq` branch and at
**pq.instantwallet.io**. instantwallet.io doesn't have this code and nothing there changes.

## What it is

The same wallet, but its signer needs two signatures for every transaction:

1. **The passkey** (P-256), checked by Safe's audited passkey signer. Its key never leaves the phone's chip.
2. **A SPHINCS- C13 key** (hashes only, 3,688-byte signatures), checked by
   [nconsigny/SPHINCS-](https://github.com/nconsigny/SPHINCS-)'s own contracts, byte for byte. Its key is made
   from the passkey's PRF secret.

The passkey signs the transaction's hash. The C13 key signs that hash tied to the network and to the signer
contract (`slhHash`), so its signature is good nowhere else.

**12-07: SPHINCS- C13 in place of SLH-DSA (Austin).** About a third of the gas. The check and the signer are
theirs, not ours: see "Theirs, byte for byte" below. A wallet made here before 12-07 has the old signer and no
longer opens: Austin is emptying his.

**What C13 is not.** It is not the NIST standard (the first signer was: FIPS 205). It is the same kind of
signature with smaller numbers and keccak256. A key is rated for 2^22 signatures (about four million), not for
any number. Their repo says: research code, not audited, not for real funds. So does this.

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
| The C13 check, one for every wallet | SPHINCS-'s verifier (`contracts/pq/SphincsC13Code.sol`; the test pins its hash) |
| The key's own contract | SPHINCS-'s `SphincsOwnerAccount` (`contracts/pq/SphincsOwnerAccountCode.sol`; the test pins its hash) |
| Addresses, the deploys | `web/lib/safe/pq/c13.ts` |
| Keys and signatures | `web/lib/safe/pq/c13wasm.ts`, over SPHINCS-'s signer in `web/lib/safe/pq/wasm/` |
| Signing off the main thread | `web/lib/safe/pq/client.ts`, `c13Worker.ts` |
| One Face ID, two signatures | `web/lib/safe/sign.ts` |
| The relay deploys the three contracts | `web/app/api/safe/relay/route.ts` |

The contracts go out through the deterministic deployer (`0x4e59…956C`) in the wallet's first send on a
network: the passkey's signer, the verifier (only if no wallet put it there yet), the key's `SphincsOwnerAccount`
naming the verifier, then `BothSigner` naming the passkey's signer and that account. The verifier is at
`0xdec06334D13439097ab6A2dF0d70de5bbA53B8b9` on every network.

The key: `HKDF-SHA256(the passkey's PRF secret, "instant-wallet pq sphincs-c13 v1")`, 32 bytes, written as the
24 BIP-39 words for them, into SPHINCS-'s own key generation (their signer takes words). Any device the passkey
syncs to makes the same key. The words are made for each signature in a worker that is closed after; they are
never stored or shown. It is a new key: nothing the first signer made is used.

## Theirs, byte for byte

From github.com/nconsigny/SPHINCS- at commit `61b63f1` (MIT, by Nicolas Consigny). `web/lib/safe/pq/wasm/README.md`
says how each file was built.

| What | How it is theirs | Checked by |
|---|---|---|
| The verifier on chain | The same 1,191 bytes as their own verifier on Sepolia, `0xc6f4009D…A5F2` (code hash `0x0e1cdafd…f85a`). | `test_the_verifier_is_byte_for_byte_theirs`: the deployed code's hash, and Sepolia asked again when `SEPOLIA_RPC_URL` is set |
| `SphincsOwnerAccount` | Their source, built in their repo with their settings (solc 0.8.33, via-ir, 200 runs). They have no copy of it on a network we can read, so there is nothing on chain to compare with. | Its hash is pinned in the test |
| The signer | Their Rust signer, built to WebAssembly, no line changed. | For one key and message its signature is the same 3,688 bytes as their Python signer's and their native one's (checked 12-07, by hand). The page refuses a signer file with another sha256 |

Built from today's source, their verifier differs from the Sepolia one only in the 32-byte note the compiler puts
at the end (their file moved folders). Ours carries Sepolia's note, so the whole code is equal.

Ours, not theirs: `BothSigner` (wedgie-pq), `Ensure`, the step from the passkey's secret to the 24 words, and the
page.

## Cost

Measured on a Base fork (`PQBoth.fork.t.sol`, `tools/pq-e2e.mjs`):

| | gas | bytes |
|---|---|---|
| A send | about 0.37M | 5,100 |
| A wallet's first send on a network | about 2.0M (1.7M once the verifier is there) | 12,900 |

With SLH-DSA (before 12-07) a send was about 1.3M gas and 9,250 bytes; real ones on Base then: `0x4e62da58…5a48b7`
(first, 2,528,089 gas, $0.05) and `0x99086bf1…78b4af` (1,171,947 gas, $0.03).

A plain passkey send is about 0.2M. On Base that is about a cent. Signing takes about 3 s on a laptop after the
Face ID (it was 1.5 s: C13 makes the signer work harder so the chain works less). A send is about 4.6 s from the
tap in headless Chrome.

## Check it

```sh
cd packages/foundry && BASE_RPC_URL=<an Alchemy URL> forge test --ffi --match-path test/safe/PQBoth.fork.t.sol -vv
cd web && NEXT_PUBLIC_PQ=1 npx next build && node tools/pq-e2e.mjs
cd web && APP=https://pq.instantwallet.io node tools/pq-live.mjs    # real money, about $0.15
```

The first: a wallet is made and sends; the passkey alone, the hash key alone, another hash key, and a signature for
another transaction are all refused; the app's addresses and codes are the contracts'; the verifier's code is
Sepolia's (add `SEPOLIA_RPC_URL=<an Alchemy URL>` and Sepolia is asked too). The second: the real page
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
- The signer is slow for what it does (about 3 million hashes a second). A faster build would cut the 3 s.

The October try (rolling SPHINCS- C11 keys) is in `docs/PQ-HYBRID.md` and the `/pq` lab page. The first signer
here (12-03 to 12-06) was SLH-DSA-SHA2-128s, checked by wedgie-pq's `SlhSigner`.

## Fixed after the 12-04 review (`docs/REVIEW-mythos-20261204.md`)

- `BothSigner` answers no instead of reverting, and its second signature is tied to the network and the contract (finding 10; wedgie-pq's `BothSigner`, 12-06).
- A missing post-quantum key is an error on the test site, never a plain passkey wallet (finding 6).
- A signature's key must be the wallet's (finding 7). Since 12-07 the signature itself is checked less before it
  leaves: their signer works the trees back up to the key's root and stops if they don't meet, but nothing here
  runs a whole verify. A bad one would be refused on chain.
- The two signers deploy through `Ensure.sol`, so one deployed by someone else first no longer burns the send (finding 4).
- The relay's own setting says a send is post-quantum, not a header from the page (finding 9).

Not fixed: recovery addresses and passkey sync are still curve keys (findings 1, 2). The page still trusts the
relay's fee and address (finding 8): the same server serves both, so a check in the page adds nothing.
