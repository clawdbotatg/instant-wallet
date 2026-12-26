# Swap

Austin, 2026-10-06: **Swap** (first in the Apps list since 10-28) swaps **any asset on any network to
any other asset on any network**, in our own swap UI.

**Built 2026-10-06:** `components/safe/SafeSwap.tsx` (the sheet), `lib/safe/swap.ts` (routers, token list, the batch,
the relay's check), `app/api/swap/tokens` (token search for the To box: LI.FI's list + DexScreener, ranked by pool
liquidity, copies of popular symbols dropped — added 2026-10-08), `lib/safe/uniswap.ts` (on-chain quotes), `app/api/swap/quote` (LI.FI, validated) and
`app/api/swap/status` (cross-chain progress). Tested: `tools/safe-e2e.mjs` swaps on a Base fork through the real UI,
once via Uniswap and once via LI.FI; `tools/safe-relay-check.mts` refuses a swap paying someone else or leaving an
approval. Cross-chain (Base → Ethereum, ETH and USDC) checked by running LI.FI's calldata on a Base fork; the
arrival side needs a real swap. Not built yet: budget swaps (Face ID alone at level 2+), the wedgie's LI.FI
decoding, the official-bridge fallback.

## What the user sees

1. **Swap** → a sheet: **From** (an asset you hold, chain shown, amount + Max) and **To** (any token on any of our
   chains, searchable, popular ones first: ETH, USDC, USDT, WETH, cbBTC/WBTC, DAI on Base and Ethereum).
2. A live quote under it: "You get ≈ 0.0123 ETH on Ethereum", minimum after slippage, the rate, our network fee,
   the bridge/DEX fee, time ("~20 s" / "~2 min"), price impact (red over 2%). Quote refreshes every ~20 s; a
   stale quote can't be signed.
3. **Sign to swap** (green) → the same signing as Send: Face ID alone inside the daily budget, the owners over it.
4. Progress: "Executing…" → for cross-chain, "Sent from Base, arriving on Ethereum…" → "✓ Executed"; the asset
   list refreshes on both chains.
5. Also reachable from an asset row later (long-press or a ⇄ next to the airplane) with From pre-filled.

## Where quotes come from: two sources, best price wins

Austin, 2026-10-06: quote both and take whichever gives more; Uniswap is also the fallback when LI.FI is down.

1. **LI.FI** (`li.quest/v1/quote`): one API for same-chain DEX aggregation and cross-chain bridges/solvers
   (Relay, Across, Stargate, …), returns a ready `transactionRequest` + `approvalAddress`. Convenient, **not
   decentralized**: a company's API (can rate-limit, geo-block, screen, disappear) and an upgradeable diamond
   contract (exploited July 2024 through a new facet that drained infinite approvals — our exact-amount approvals
   reset to 0 in the same tx are why that can't hit us). Quoted through our own `/api/swap/quote` (key
   server-side, response validated before the browser sees it).
2. **Uniswap, straight on chain** (same-chain only): quote with QuoterV2 via plain RPC calls, from the browser —
   no API, no key, nothing to go down but an RPC. Execute through SwapRouter02 (recipient = the Safe,
   `amountOutMinimum` from the quote and slippage). Try the common fee tiers (0.05 / 0.3 / 1%) and one hop through
   WETH or USDC.

**Picking:** fetch both in parallel (same-chain); compare what lands in the wallet **after** every fee (DEX/bridge
fees, LI.FI's integrator fee if any, our relay fee — the Uniswap path's batch is smaller, so its gas is cheaper);
show the winner with a small "via Uniswap" / "via LI.FI (Across)" line. If LI.FI times out (6 s on one network, 15 s across two) or errors, the
Uniswap quote is the answer. Cross-chain has no decentralized equivalent of the same quality: when LI.FI is down,
offer the official Base bridge (Ethereum → Base in minutes; Base → Ethereum takes 7 days — said plainly) or
"try again later".

No integrator fee of ours (LI.FI takes its own 0.25%, shown in "Price + fees"). LI.FI is asked for the CHEAPEST
route: across chains that can be a slow bridge (Base → Ethereum USDC: Polymer, ~18 min) when the fast one costs
~$1 more on $20 — the screen shows the arrival time.

## How a swap executes (a Safe batch, through our relay)

One Safe tx via MultiSendCallOnly 1.4.1 (the same path as Send, `lib/safe/send.ts`):

    [ approve(approvalAddress, exact amount) ]   — ERC-20 only
    call LI.FI diamond (transactionRequest.data, value)   — or Uniswap SwapRouter02
    [ approve(approvalAddress, 0) ]              — no allowance outlives the tx
    fee transfer to the relayer                  — as today (USDC or ETH)

Checks before signing (in the browser) and again in the relay:
- `toAddress` / receiver in the quote = **this Safe's address** (same address on every chain — counterfactual is
  fine: funds land and the Safe deploys there on its first send).
- `to` = the LI.FI diamond for that chain (pinned list), `fromAmount` = what the user typed, `toAmountMin` matches
  the slippage shown.
- The wedgie screen: it decodes MultiSend already; the diamond call shows as "contract call to LI.FI, value X" —
  add a LI.FI selector table to the wedgie decoder later.

**Relay guard** (`lib/safe/relayGuard.ts`): a swap goes through a router pinned per chain, approvals exact and zeroed
in the same batch. A site's other calls only in an owner-signed batch, never into the wallet itself.

## Who can sign a swap (the hard part)

- **Level 1** (burner is the only owner): Face ID, any size. Works with the plan above as-is.
- **Level 2+, over budget**: the owners (Face ID + hot / wedgie), exactly like a big Send. Works as-is.
- **Level 2+, inside the daily budget (Face ID alone through Zodiac Roles)**: the budget today only allows
  `transfer` of USDC and plain ETH sends. A swap through Roles needs a permission on the LI.FI diamond, and Roles
  can't check where a bridge delivers (receiver is deep in the calldata, different per bridge). Options:
  a. Budget swaps only for same-chain swaps through one router whose recipient Roles *can* pin (e.g. Uniswap
     Universal Router / 0x with recipient = avatar), counted against the USDC/ETH allowance.
  b. A tiny audited-pattern guard contract: the budget key may call it; it pulls the input, calls LI.FI, and
     reverts unless the Safe's balance of the output (same chain) rose by `toAmountMin` — cross-chain can't be
     checked this way.
  c. Swaps always need the owners at level 2+ (simplest; a phone-only user at level 2 can't swap without the
     computer).
  Recommendation: ship **c** first, then **a** for same-chain budget swaps. Cross-chain from the budget stays
  owners-only until there's a design that proves where the funds land.

## Build order

1. `/api/swap/quote` (LI.FI, server-side key, validation) + `lib/safe/uniswap.ts` (QuoterV2 quote +
   SwapRouter02 calls, browser-side) + the best-price pick + token list endpoint (LI.FI `/tokens` for our chains,
   cached, merged with what the wallet holds).
2. `components/safe/SafeSwap.tsx`: the sheet, From/To pickers (reuse SafeSend's asset picker + a token search
   sheet), live quote, slippage (0.5% default, tap to change), review.
3. `lib/safe/swap.ts`: quote → batch calls + checks above; sign through the existing `prepareOwners` /
   `finishOwners` (level 1 and owners paths).
4. Relay guard: the swap shape.
5. Cross-chain status: poll LI.FI `/status` until DONE/FAILED; show "arriving" on the destination chain; a
   refund (bridge failed) shows where the funds went back to.
6. Tests: `tools/safe-e2e.mjs` gets a same-chain USDC→ETH swap on the Base fork with a live LI.FI quote; a
   relay-check case for a swap batch with a wrong receiver (refused) and a leftover approval (refused);
   cross-chain checked once for real with a few dollars (Base USDC → Ethereum ETH).
7. Later: same-chain budget swaps through Roles (option a), wedgie selector table, swap from an asset row.

## Open questions for Austin (built with the first answer; easy to change)

- Integrator fee: none for now.
- "To" list: a short curated list per chain + what you hold + paste-an-address (not LI.FI's whole list).
- Level 2+ swaps need the owners (option c): the phone alone can't swap there yet.

## CoW (added 2026-12-01)

A third source, for a swap with no relay and no coin for the fee (a Gnosis user, 12-01: all in EURe, no xDAI or
USDC, stuck). `lib/safe/cow.ts`, `lib/safe/cowSend.ts`, `app/api/swap/cow`.

- The wallet signs an order off chain (ERC-1271: the Safe's fallback handler checks the passkey). A solver fills it
  and takes its cost out of the coin being sold. Nothing goes through our relay.
- The approval is a signed Safe transaction, for exactly what is sold, that the solver runs just before the swap (the
  order's pre-hook). Nothing stays approved. Not filled in 5 minutes: nothing happened at all.
- Two Face IDs: the approval, then the order. If the phone refuses the second, the next tap asks only for the order.
- When it's used: it lands 0.3% more than Uniswap and LI.FI, or they have no route, or the wallet can't pay the
  relay's fee. Only on one network CoW is on (Ethereum, Gnosis, Base, Arbitrum, Polygon, Avalanche, BNB), selling a
  coin (not the network's own), from a wallet already set up there and signed by its passkey alone.
- Not on a copy on your own computer unless forced (`localStorage iws.swapVia = "cow"`), never with No external
  traffic on. CoW is asked for a price with no wallet address; it learns the wallet on a swap it wins.
- Activity names it "Swap · CoW".
- Tested live: `tools/cow-live.mts` (Base and Gnosis, no browser: a Safe with none of the network's coin sells one)
  and `tools/cow-e2e.mjs` (the Swap screen on Base).
- Not built: a wedgie or more signers, selling the network's own coin, sending any coin with no fee coin (an order
  that buys the same coin for someone else).

## Ladder (added 2026-12-06)

Austin, 12-06: "I want to move a quarter of an eth to USDC every increase of $50 in the price of eth." An app in the
Apps list (instant-wallet-apps `/ladder`), not this screen. Sell a little ETH each time its price steps up, or buy
with USDC as it steps down.

- Each step is a CoW limit order, good for 180 days. One transaction of the wallet's places a ladder: wrap the ETH,
  let CoW take exactly the total, switch each order on (`setPreSignature`). So it works with any signers (a wedgie,
  two of three): it is a plain batch on the usual card.
- That approval outlives the transaction, and the card says so. The red ✕ on a step switches it off, lowers the
  approval and unwraps the ETH.
- A solver fills a step at its price or better. Nothing of ours runs then: no relay, no fee coin.
- The card says "Switch a CoW order on or off" and the order's id (clear-descriptors
  `registry/cow-protocol/calldata-GPv2Settlement.json`). The id is a hash: the card can't say the step's price. What
  bounds it is the approval, which is exact.
- Base and Ethereum, ETH and USDC. Tested on forks against the real settlement contract (that repo's
  `tools/ladder-fork.mts`) and through the frame (`tools/ladder-e2e.mjs`). Not yet filled by a real solver.
- Buying on a schedule is the Daily app, below.

## Daily (added 2026-12-06)

Austin, 12-06: "Every day, I want to buy x amount of eth with my USDC." An app in the Apps list (instant-wallet-apps
`/daily`). Buy a little ETH every hour, day or week, or sell a little. Austin picked CoW's TWAP over our server doing
the swaps.

- A plan is ONE standing order in CoW's ComposableCoW: this much, this often, this many times, never past a worst
  price. CoW's watch tower posts each part when its time comes and a solver fills it. Nothing of ours runs.
- At each fill the settlement contract asks the wallet whether the part is real (ERC-1271). The wallet's fallback
  handler answers. So the wallet must be on Safe's ExtensibleFallbackHandler with ComposableCoW as the checker of CoW
  orders: the wallet offers "Turn on" over the app, and Revoke turns it off (`lib/safe/repeat.ts`, `components/safe/Repeat.tsx`). An app can't make that
  change. Everything else the wallet signs is checked by its signers, as before.
- One transaction of the wallet's starts a plan: (wrap the ETH,) let CoW take exactly the plan's total, place the
  order. The red ✕ takes the order away, lowers the approval and unwraps the ETH. Ladder and Daily share the one
  approval: each adds to it and takes its own part off.
- The card says "Place a standing CoW order" (clear-descriptors `registry/cow-protocol/calldata-ComposableCoW.json`).
  The terms are one packed field: the card can't say the amounts. What bounds a plan is the approval, which is exact.
- The app lists plans from ComposableCoW's own events, only while ComposableCoW still holds them, and counts the
  parts bought from the settlement contract under ids worked out in the app.
- Base and Ethereum, ETH and USDC. Tested on forks of both against a Safe 1.5 and the real contracts (that repo's
  `tools/daily-fork.mts`: a part fills each day, never twice, early, under the limit or after a stop; the wallet
  still signs messages the plain way) and through Settings and the frame (`tools/daily-e2e.mjs`). Not yet run by
  CoW's real watch tower with real money.

## Stop loss (added 2026-12-06)

After a look at what is already built for Safes (Austin, 12-06: "come up with more apps that could use those
things"; he said go on stop loss, then allowances). An app in the Apps list (instant-wallet-apps `/stop`): sell this
much ETH for USDC if ETH drops to a line.

- One standing order in ComposableCoW, of CoW's StopLoss kind (`0x412c…42e7`). It says "sell" only while Chainlink's
  ETH price (over Chainlink's USDC price) is at or under the line, and the sale must bring at least the floor. It
  fills once. If ETH falls past the floor before it sells, it waits.
- It needs standing orders on, as Daily does (the name was "Repeating orders" for a few hours).
- One transaction places it: wrap the ETH, let CoW take exactly that much more, place the order. The red ✕ removes
  it and unwraps the ETH.
- CoW's README says some order kinds were added after its audits and are outside them. Which, it doesn't say: this
  one may be. The contract is short and was read (it only ever offers the one order written into it).
- Tested on forks of Base and Ethereum against a Safe 1.5 (that repo's `tools/stop-fork.mts`: nothing for sale above
  the line, even with a proof built by hand; at the line it fills once, never under the floor, never after removal)
  and through Settings and the frame (`tools/stop-e2e.mjs`). The line was tried from both sides of today's price,
  not with a moved price feed. Not yet run by CoW's real watch tower with real money.

