# Instant Wallet

**Read `EXPECTATIONS.md` first, before any work.** It's what the wallet must always do, in priority order. A
change that breaks one doesn't ship. The highest: I should never see memory errors coming from the wedgie.

**Clear signing:** read `../clear-descriptors/MAP.md` first (all the repos, the marks). A call no one can read gets a descriptor, never new code.

Before pushing a UI change: `node web/tools/same-check.mjs` (seconds). When Austin gives a new "always do X" rule, add it to
EXPECTATIONS.md #2 and to that check in the same change, then fix every place it fails.

**The store (Upstash):** `docs/STORE.md` says where it is, where its keys are and what breaks without it. Don't ask Austin.

**Two modes:** read `docs/MODES.md` before any CROPS, privacy, proving or rate-limit work. A copy on your own computer
is "mountain man": as CROPS as possible, on by default, whatever it costs. instantwallet.io and the app are "finance
bro": very smooth, no added waits or node calls. A setting that trades one for the other takes its default from
`web/lib/mode.ts`, never `isLocal()`.

## What to show first (Austin, 11-30)

Any picture or blurb of Instant Wallet (store screenshots, share cards, a README top) leads with the wallet itself and
these points: fast (a wallet in seconds), clean, no seed phrase, social recovery, backed by Safe. The model is the share
card, `web/public/og4.png`. Never lead with another site's page.
