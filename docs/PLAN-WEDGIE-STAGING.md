# Plan: staging for the wedgie, and its move to build 2

Written 2026-12-12. These two plans are for the wedgie session and live in its repo (clawdbotatg/wedgie-dev,
`docs/PLAN-STAGING.md` and `docs/PLAN-PQ-BUILD-2.md`, commit `56bbf536`). This is a copy, so this repo says what we
asked for. If the two differ, theirs is the newer one.

Staging names (Austin, 12-12): the wallet `stage.instantwallet.io` (being set up in another session; until then
`pq.instantwallet.io`), the wedgie `stage.wedgie.dev`.

---

### Plan: a staging site for the wedgie, like Instant Wallet's

Written 2026-12-12 by the Instant Wallet session, for the wedgie session. Austin: "I think we also want the wedgie
to do all the staging stuff that we do with the Instant Wallet."

### Why

Today a push to `main` here is live on wedgie.dev, and PQ Safe Signer goes to every wedgie that updates. There is
no place to try a change with real keys and real money first. Instant Wallet has one: pq.instantwallet.io. Every
post-quantum change lands there, gets used for real, and only then goes to instantwallet.io on Austin's word.

### What Instant Wallet does (copy these)

| | Instant Wallet | The wedgie should |
|---|---|---|
| A staging site | pq.instantwallet.io, its own Vercel project (`instant-wallet-pq`). `stage.instantwallet.io` is being added (12-12). | `stage.wedgie.dev`, its own Vercel project. |
| A staging branch | `pq`. Never merged to `main` without Austin's word. `main` is merged into it. | The same, here and in wedgie-pqsafe and wedgie-pq. |
| Deploy | Not on push. By hand from the branch: `vercel deploy --prod`. | The same. A push to the staging branch must not touch wedgie.dev. |
| One switch | `isPQ()`: true on the staging site's name only. New things are behind it. | One check on the site's name. Nothing new shows on wedgie.dev. |
| Real keys | Staging asks for the real site's passkeys, so a real wallet can be upgraded there. | A real wedgie, with its real chip key, works on staging. |
| Its own money and store | Its own relay key, its own keys in the store (`pq:`). | Its own keys for anything the site pays for or saves. |
| On your own computer | `./run-local.sh --pq` | A local copy of the staging site, if cheap. |
| Shared contracts | We deploy and verify them on every network before the site offers them. No user's fee ever has them. | The same. See below. |
| A check that it is all out | `tools/pq-out-check.mts` fails while a network is without the code or the Etherscan verification. | The same check for the wedgie's factory and verifier. |
| An update, tried | A fork test in a real browser: a wallet on the old build, the notice, Update, the new build. | The same on the emulator: a wedgie on the old version, the update, a send after. |
| Real money | One real, small upgrade and send on staging before anything moves to the real site. | The same, with a real wedgie. |
| What it says | `docs/PQ.md` says what is staging, what is tested and what is not. | The same, here. |

### The firmware and the app need a staging lane too

The site is half of it. A wedgie installs PQ Safe Signer from the shelf, and that is live for everyone.

- **A staging version of the app** that only the staging site offers. wedgie.dev keeps offering the last version
  Austin moved over.
- **The emulator** (wedgie.dev's own) runs the staging version on the staging site, so a change is seen signing
  before it is on a real wedgie.
- **A real wedgie can go back.** Putting the live version back on must work, and its Safes must still sign.
- **Memory:** a staging build is checked on a real wedgie (`--frag`), not only the emulator. EXPECTATIONS, rule 0.

### Rules that come with it (Austin's words)

- "we should deploy and verify everything first - NOT put the costs on the first user" (12-12). Every shared
  contract of a rollout is on every network, from our wallet, before the site offers it.
- "you need to remember to verify on etherscan too" (12-12). Etherscan on every network, and Sourcify. No key to
  ask for: the `verify-contracts` skill in the library, or `docs/VERIFY.md` in instant-wallet (branch `pq`).
- "it is a good practice to go through the motions of upgrading just to make sure it is nice and smooth" (12-12).
  Each new build is rolled out on staging as a real update, even a small one.
- An update is a notice, one button and the signatures it needs. Never a new wallet, never moving money by hand.

### Ask Austin first

1. ~~The staging site's name.~~ Answered 12-12: **`stage.wedgie.dev`**. The wallet is getting `stage.instantwallet.io`
   (set up in another session, for the real wallet), and Austin: "We need that for wedgie too." It needs a DNS
   record for `stage` where wedgie.dev's DNS is kept, pointing at the Vercel project. If you have no login there,
   give Austin the exact record to add.
2. **Is `/pqsafe` on wedgie.dev frozen** at today's version until he moves staging over, or does it come down?
3. **Who has a staging wedgie?** One board kept on the staging version, or any wedgie can switch.

### To do

1. [ ] Ask the two open questions above.
2. [ ] Staging branch in wedgie-dev, wedgie-pqsafe and wedgie-pq. Write "never merged to `main` without Austin's
   word" into each repo's CLAUDE.md.
3. [ ] A second Vercel project for the staging site, deploy by hand only. Check a push to the staging branch does
   not deploy wedgie.dev.
4. [ ] The one switch (the site's name). Move the post-quantum pages behind it.
5. [ ] The staging version of PQ Safe Signer: only the staging site offers it. The emulator runs it there.
6. [ ] The out-check: the wedgie's shared contracts have code and are verified on Etherscan on every network the
   site lists. Copy `web/tools/pq-out-check.mts` from instant-wallet (branch `pq`).
7. [ ] The update test on the emulator: old version, update, send.
8. [ ] A page in `docs/` that says what staging is, how to deploy it and what has been tried with real money.
9. [ ] **First use: build 2.** `docs/PLAN-PQ-BUILD-2.md` goes out through staging, start to finish.
10. [ ] Tell the Instant Wallet session when `stage.wedgie.dev` is up: the wallet's staging site should talk to
    the staging wedgie, and instantwallet.io to the live one.

### Read

In instant-wallet, branch `pq`: `docs/PQ.md` ("What is shared with the real wallet, and what isn't", "The site",
"A new build, step by step"), `docs/VERIFY.md`, `web/tools/pq-out-check.mts`, `web/tools/pq-upgrade-e2e.mjs`,
`EXPECTATIONS.md` #9.

---

### Plan: move the post-quantum wedgie to leanSPHINCS build 2

Written 2026-12-12 by the Instant Wallet session, for the wedgie session. Austin: "we can update wedgie from that
repo, right, not us doing it? you write a plan and put it in their repo."

**This goes out through staging first: `docs/PLAN-STAGING.md`.** Nothing here lands on wedgie.dev or on every
wedgie until Austin moves it over.

### What changed

The Ethereum Foundation changed their verifier once since we pinned it. Commit `28e21de` (their PR #67): a
signature whose WOTS+C digits don't add up to 340 is now turned down before the chains are walked. Same answers
as before, less gas for a bad signature. Nothing else in `evm/src/LeanSphincs.sol` changed between `1758c48` and
`a6d1db6` (read 12-12).

| | build 1 (the wedgie today) | build 2 |
|---|---|---|
| `ethereum/lean-sphincs` commit | `1758c48` | `28e21de` |
| The verifier (deterministic deployer, salt 0) | `0x141120F50842B1334d7237d300cc5Dd003eA28cD` | `0x6B7E6C45BB2236fA469658c2bFF980841BE4a5Ec` |
| keccak256 of the creation code | `0x19110b7a…5d90` | `0x44c752c4…0a25` (11,561 bytes) |
| keccak256 of the code on chain | | `0xf8d8fcc5…29a8` |
| On | Ethereum, Base | Ethereum, Base, Gnosis, Optimism, Arbitrum |

Build 2 is already out. We put it on all five networks on 12-12 and verified it on Etherscan and Sourcify on each.
**Nothing to deploy for the verifier, and no user pays for it.** Settings to rebuild it: their own
(`forge build` in `evm/`, solc 0.8.39, via-ir, 1,000,000 runs, cancun). The bytes are also in
`instant-wallet` branch `pq`: `packages/foundry/contracts/pq/LeanSphincsCode2.sol`.

Instant Wallet (branch `pq`, pq.instantwallet.io) is on build 2 since commit `e00f1ad`.

### The hard part: the wedgie's address changes

The verifier's address is a constructor argument of `LeanKey`. So a new verifier gives a new `LeanKey` address,
so a new `BothSigner` address. **That is the address on the wedgie's screen**, and the one that owns its Safes.

- The keys don't change. Same chip key, same leanSPHINCS key, same signatures.
- A Safe owned by the build 1 address stays owned by it until someone swaps the owner.
- The post-quantum key signs a hash tied to the `BothSigner` address (`slhHash`). So a wedgie that only knows its
  build 2 address can't sign for a Safe still owned by its build 1 address.

So the wedgie has to know both addresses for a while, and each Safe needs one owner swap.

### Decide first (ask Austin if the repo doesn't already say)

1. **Which address is on the home screen after the update?** Our guess: the build 2 one, with the old one still
   signed for. EXPECTATIONS in instant-wallet says a wedgie is always shown as its own screen address.
2. **Who does the swap?** In Instant Wallet a passkey wallet does it itself: a red 1 on the gear, Update, two
   Face IDs (`swapOwner(old, new)` plus a check that the new owner can sign, in one batch). For a wedgie's own
   Safe on wedgie.dev/pqsafe the same shape would be: one transaction, signed by the old address, that swaps in
   the new one and proves the new one signs.

### To do

1. [ ] **wedgie-pq:** add build 2's creation code beside `contracts/src/LeanSphincsCode.sol` (keep build 1: old
   Safes use it). Pin both hashes and both addresses in `Pin.t.sol` / `AuditCheck.t.sol`. A test: one signature
   passes on both builds; a bad digit sum fails on both.
2. [ ] **wedgie-pq:** `SphincsSafeFactory` names its verifier, so a build 2 factory is a new address. Deploy it on
   every network the site lists, from our own wallet, and verify it on Etherscan and Sourcify **before** the site
   offers it. Austin, 12-12: "we should deploy and verify everything first - NOT put the costs on the first user".
   How to verify with no key to ask for: the `verify-contracts` skill in the library, or `docs/VERIFY.md` in
   instant-wallet (branch `pq`).
3. [ ] **wedgie-pqsafe:** `pqsafe_addr.py` `VERIFIER` becomes a list of builds. Work out and keep the address for
   each. Sign for a Safe by the address that owns it. Check memory on a real wedgie (`--frag`): this adds one more
   address to work out, once per key.
4. [ ] **wedgie-dev:** `src/safe/pqaddr.ts` the same: `VERIFIER` per build, `ownerAt` / `bothAt` take a build,
   newest by default. `tools/test_pqaddr.mjs` covers both.
5. [ ] **wedgie-dev:** the update itself on `/pqsafe`: a Safe owned by the old address gets one "Update" that swaps
   to the new one, both keys signing once. Test on a fork with a Safe made on build 1.
6. [ ] **wedgie-dev:** `src/pages/pq.ts` lists the contracts: add build 2's verifier and the new factory, keep the
   old ones under "before December 12".
7. [ ] **Tell the Instant Wallet session** when 3 and 4 are pushed. We then run our checks (below).

### What Instant Wallet already does

- It looks for a wedgie on every build: `pqWedgieAt` in `web/lib/safe/pq/lean.ts` tries each build's address
  against the wedgie's screen address, newest first. So a wedgie still on build 1 should keep working as a
  co-signer there. Not yet run with a real wedgie on build 1 and the wallet on build 2.
- Not built: swapping a wedgie co-signer's old address for its new one inside an Instant Wallet. If the wedgie's
  screen address changes, the wallet that has it as a signer needs that swap. Say when you have picked the answer
  to "Decide first" and we build it to match.

### Checks, ours, after your push

```
cd instant-wallet/web   # branch pq
npx tsx tools/pq-wedgie-check.mts <wedgie-dev>/src/safe     # the two sides work out the same addresses
node tools/pq-wedgie-e2e.mjs                                # a PQ wedgie signs in the wallet
npx tsx tools/pq-out-check.mts                              # build 2 is on every network, verified
```

Today the first one fails on its first line (the verifier: `0x6B7E…a5Ec` here, `0x1411…28cD` there). That is
expected until step 4. It reads `A.VERIFIER`, `A.ownerAt(pk)`, `A.bothAt(pk, c)` and `A.slhHash(...)` from
`pqaddr.ts`: keep those names giving the newest build, or tell us the new ones.
