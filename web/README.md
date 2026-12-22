# Instant Wallet — the website

The live app: a passkey wallet on a Gnosis Safe, same address on 14 networks. What's built: `../docs/SAFE-APP.md`.

```sh
npm install
npm run dev            # http://localhost:3000
npx tsc --noEmit       # types (CI runs this on every push)
node tools/same-check.mjs   # EXPECTATIONS.md #2, before pushing a UI change
```

## Vercel

Root Directory `web`, framework Next.js. Push to main deploys. Passkeys are bound to the hostname: a key made on a
preview URL won't work on instantwallet.io.

## Env

Names only. Values live in Vercel and in `web/.env.local` (gitignored).

| var | for |
|---|---|
| `ALCHEMY_API_KEY` | every chain read, balances, prices. Server only; browsers go through `/api/rpc/<chain>` |
| `RELAYER_PRIVATE_KEY` | the relay's key (pays gas, gets the fee) |
| `RELAY_KV_URL`, `RELAY_KV_TOKEN` | Upstash: relay limits, alerts, drops, the shared tx queue. Where it is and how to read it: `../docs/STORE.md` |
| `NEXT_PUBLIC_CHAINS` | optional. All 14 by default; `8453,1` for a few; `31337` for a local anvil |
| `KV_FILE` | optional: without Upstash, keep the store in this JSON file (run-local.sh) |
| `INDEXER_URL` | optional: your own indexer (github.com/clawdbotatg/iw-indexer); coins and prices on the networks it reads come from it, not Alchemy (run-local.sh starts it when you give a node) |
| `SIM_URL` | optional: your own simulator (github.com/clawdbotatg/iw-sim); the page asks it first, through /api/local/sim, and sim.instantwallet.io only when it has no answer (run-local.sh starts it) |
| `WEDGIE_CLEAR_DIR` | optional: a copy of wedgie.dev/clear (wedgie-dev public/clear); a local copy serves the wedgie's words from it at /clear/ (run-local.sh) |
| `CLEAR_REGISTRY_DIR`, `CLEAR_OURS_DIR` | optional, both: git clones of the EF clear-signing registry and clear-descriptors; tx words come from them, not GitHub (run-local.sh) |
| `RPC_URL_<chainId>` | optional: your own node for that network (`RPC_URL_1=http://127.0.0.1:8545`); first choice over everything below |
| `BEACON_URL_<chainId>` | optional: your node's consensus side, so proofs need no prover (run-local.sh finds it) |
| `IW_LOCAL` | `1` on a copy on your own computer (run-local.sh sets it) |
| `BASE_RPC_URL`, `MAINNET_RPC_URL`, `LOCAL_RPC_URL` | optional: another RPC for that chain (a fork, in tests) |
| `SAFE_API_KEY` | Safe's Queue Service and Transaction Service (shared transactions) |
| `LIFI_API_KEY` | Swap quotes |
| `ZERION_API_KEY` | positions |
| `POSITIONS_URL` | optional: your own positions service (github.com/clawdbotatg/iw-positions); Aave, Spark, Compound, Morpho and Uniswap v3 positions on the networks it reads come from your node, not Zerion (run-local.sh starts it) |
| `NEXT_PUBLIC_WC_PROJECT_ID` | WalletConnect |
| `NEXT_PUBLIC_APPS_URL` | optional: where the Apps come from (default instant-wallet-apps.vercel.app). run-local.sh sets it to your own copy, `https://local.instantwallet.io:4174`, at build time |
| `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET` | Deposit with Coinbase |
| `NAME_SIGNER_KEY`, `NAME_RESOLVER` | names (alice.inst.eth): the key that signs lookups for other wallets, and the resolver it signs for. `../docs/NAMES.md` |
| `ALERT_MAIL_USER`, `ALERT_MAIL_PASS`, `ALERT_SITE` | recovery alerts by email |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_NAME`, `TELEGRAM_WEBHOOK_SECRET` | recovery alerts by Telegram |
| `NEXT_PUBLIC_VAPID_KEY`, `VAPID_PRIVATE_KEY` | recovery alerts by push |
| `DROP_SECRET`, `DROP_ADMINS`, `DROP_RELAYER_PRIVATE_KEY`, `DROP_TEST` | drops (`../docs/DROPS.md`) |
| `RELAY_LOSS_CAP_USD` | optional: the most the relay may lose in a day before it stops (default 50) |
| `OPS_TELEGRAM_CHAT` | optional: the Telegram chat that hears about relay trouble |
| `LOCAL_TOKENS`, `LOCAL_TOKENS_ONLY`, `NEXT_PUBLIC_LOCAL_TOKENS`, `NEXT_PUBLIC_TEST_FEE_ALLOWANCE` | tests on a fork only |

## Tests

The table in `../docs/SAFE-APP.md` ("Tests"). Each tool's header says how to set it up. The tools that say
`npx tsx` need nothing installed.
