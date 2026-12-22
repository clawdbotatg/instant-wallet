# Two modes: mountain man and finance bro

Austin, 2026-11-24. One wallet, two ways to run it. Read this before any CROPS, privacy, proving or rate-limit work.

| | Mountain man | Finance bro |
|---|---|---|
| Where | a copy on your own computer (`./run-local.sh`, local.instantwallet.io) | instantwallet.io, the iPhone app |
| Goal | as CROPS as possible | very smooth |
| Checking and privacy | all of it, the hard way | what's free or nearly free |
| Cost of that | yours: more calls to your own node, slower, red when a proof can't be had | must not show: no slower screen, no hitting our rate limits |

CROPS = Censorship Resistance, Open source, Privacy, Security. The plan against EF's criteria: `docs/CROPS.md`.

## The rules

1. **The local copy is where we score CROPS.** Anything that makes the wallet check more, trust less or leak less
   goes there first, on by default, even when it's slow or costs 600 node calls an hour. Those calls go to the
   person's own node, which is what they want.
2. **The site stays smooth.** A change there may not add a wait, a red screen that depends on someone else's server
   being up, or node calls that eat our limits (Alchemy bill, `/api/rpc` per-IP limits: `EXPECTATIONS.md` #6). It
   still does every cypherpunk thing that costs nothing: clear signing, the raw bytes, no tracking of what you do,
   fail closed.
3. **The place is the mode (Austin 12-11).** Running it locally already says "do it all here, leak nothing". There
   is no Mode switch. A local copy is mountain man, the site (and stage) is finance bro.
4. **Mountain man has one switch:** Settings → Networks → "Show networks I run no node for", off once you have a
   node. Off is what the code calls No external traffic (`lib/noext.ts`): nothing leaves the computer but calls to
   your own nodes, and only their networks show. Proving, your indexer, your simulator: on wherever they can be, no
   switch.
5. **Finance bro has one switch:** Settings → Your node → Prove (balances and the signing preview, strict), per
   network, off until turned on.

## In the code

- `web/lib/mode.ts`: `mode()`, `mountain()`, `proveByDefault()`. `iws.mode` in the browser overrides the place, for
  tests only (a dev server is a local copy).
- **A new setting that trades smooth for checked reads its default from `lib/mode.ts`, never from `isLocal()`.**
  `isLocal()` is for things that need the local server (the second table).
- `npx tsx web/tools/mode-check.mts`: what each mode turns on, and that a hand-set switch wins.
- Add every new mode-driven setting to the first table below, and to that check.

## What the mode sets

| Thing | Mountain man | Finance bro | Why bro is off |
|---|---|---|---|
| Balances proven (Ethereum, Gnosis) | on, no switch | the Prove switch | about a node call per coin per round, ≈600 an hour on our Alchemy key |
| The signing preview proven by a light client | on, strict: red when it can't prove; no switch | soft (11-25): the simulator is asked too and is the answer when the proof is late or the prover is down. Strict with the Prove switch | strict would turn every signing red when the prover is down |
| Only your own nodes (No external traffic) | on, once you have a node (12-11). Off with "Show networks I run no node for" | never | it can't work on the site: there is no node of yours to ask |
| Balances and prices from your indexer | on wherever it reads the network, no switch | never | needs the local server |

**Soft (11-25, `lightSoft` in `web/lib/safe/sim.ts`):** at most 0.8 s more wait, 20 proven previews an hour a page
(a preview is 10 to 13 proof calls on our key, about a third of a Home load against `/api/rpc`'s limits). Colibri's
prover and beaconcha.in see the person's IP, not their address. Turned on by hand it's strict; turned off it's off.
Not timed on a phone.

**No prover (11-25):** a local copy that reaches your node's consensus side (its beacon API: `BEACON_URL_<chainId>`,
found by `run-local.sh` beside your node) builds the proofs in the browser from your node alone. No prover, no
checkpoint server. Lighthouse must run with its light client server on.

**Only your own nodes, by default (12-11):** a local copy turns it on at the first page load, once it has a node
that isn't Alchemy. With no node of your own it stays off. The switch, once flipped by hand, stays (`lib/noext.ts`:
who set it is kept beside the file). `npx tsx web/tools/noext-default-check.mts`.

While it is on, a network is proven only where your node proves by itself, or where you set a prover of your own
(Settings → Your node, the second box): Colibri's prover is outside.

## What only a local copy can do (needs its own server, not a mode switch)

| Thing | Local copy | Site |
|---|---|---|
| Relay | your own (Settings → Your relay), or your browser wallet executes | ours |
| Coins, prices, a coin's price over time (its chart, the 24-hour move), Activity, NFTs | your own indexer on your node. The chart starts the day the indexer did: it writes each held coin's price down every 5 minutes (12-07) | Alchemy through our server |
| Simulator | the one on your computer first | sim.instantwallet.io |
| Positions (Aave, Spark, Compound, Morpho, Uniswap v3) | your own positions service on your node (12-12); other protocols from Zerion with your own key, or not shown | Zerion |
| Swaps | Uniswap from your node; LI.FI only when it must, marked "sees your wallet" | Uniswap + LI.FI |
| Only your own nodes | on by default; "Show networks I run no node for" turns it off | not there |
| Your node over Tor | from your computer, no gateway | from the browser, through a gateway |
| Page-visit counts (Plausible) | never loaded | on for now (to be removed) |
| Drops, new names, alerts, Deposit | off | on |

## To do (not built)

- Move more into the first table as it's built: logos packed in the app, staggered reads per network, a relay URL.
- Bro mode proving "within sane limits": prove only the few biggest coins, or only before a send, once proofs can
  come from BuidlGuidl nodes and not our Alchemy key.
- The sheet's "a protection is off" mark. If it goes on Home, it goes at the very bottom.
