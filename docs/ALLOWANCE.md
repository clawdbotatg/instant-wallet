# Allowance (added 2026-12-06)

After a look at what is already built for Safes (Austin, 12-06: "come up with more apps that could use those
things"; he said go on stop loss, then allowances). An app in the Apps list (instant-wallet-apps `/allowance`): let
another wallet take up to an amount of USDC or ETH each day, week or month.

- It is Safe's own AllowanceModule v0.1.0 (`0xCFbF…3134`, the one behind Safe{Wallet}'s spending limits), the same
  address on Base and Ethereum. Nothing of ours on chain, nothing of ours runs.
- The wallet offers "Turn on" over the app, and Revoke turns the module off (`lib/safe/repeat.ts`, `components/safe/Repeat.tsx`): an app
  can't call into the wallet. `state.ts` doesn't list it as a stranger.
- Give: one transaction names the other wallet to the module and sets its allowance. The red ✕ ends it.
- Take: the other wallet opens Allowance, pastes the giver's address (kept in that browser), and takes. The module
  sends the coin from the giver's wallet. The taker pays its own fee. It can't take more than is left in the period,
  and what isn't taken doesn't add up.
- The module holds a period in minutes, up to 65,535: a month is 30 days, there is no year.
- The taker is a wallet that calls the module itself (an Instant Wallet, any Safe, a plain account). The module
  takes no signature from a contract wallet, so there is no "sign and let someone else send it" for a Safe.
- The card says "Give an allowance", "Take from an allowance", "End an allowance" (clear-descriptors
  `registry/safe/calldata-AllowanceModule.json`).
- Tested with two Safes 1.5 on forks of Base and Ethereum (that repo's `tools/allowance-fork.mts`: takes within it,
  not over, again after the period, not once ended or the module is off, nobody else) and in two browsers on a Base
  fork (`tools/allowance-e2e.mjs`). On the fork the taker's card said "Would fail now": the simulator reads the real
  chain, where the fork's allowance isn't. Not yet tried with real money, a phone or a wedgie.
- v1.0.0 of the module exists and is audited, but Safe's own deployment list has only v0.1.0 for both networks.
