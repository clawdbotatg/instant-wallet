# The store (Upstash)

Instant Wallet's server keeps its small shared state in one Upstash Redis database. The code is `web/lib/kv.ts`.
Vercel has its keys as `RELAY_KV_URL` and `RELAY_KV_TOKEN`.

## Where it is

- It is the **same database as zkllmapi's** (its nullifier store). Not a Vercel store: the keys were pasted into
  Vercel by hand on 10-05.
- The keys are on Austin's machine in `~/clawd/clawd-md/.env.clawd`: `UPSTASH_URL`, `UPSTASH_TOKEN`,
  `UPSTASH_READONLY_TOKEN`. Never print or commit them.
- Austin doesn't know the Upstash account (12-01). Don't ask him to sign in. Which login owns it, and which plan it
  is on, are not written down anywhere yet. When you find out, write it here.

## What uses it

Relay locks, send counts and bans (`lib/safe/relayGuard.ts`), rate limits (`lib/limit.ts`, `lib/rpcWatch.ts`), names,
drops, alerts, the shared tx queue. The private dashboard reads it too (keys `dashx:*`).

## How often it's hit

- A visitor on the front page with no wallet: never.
- An open wallet: once for each chain read through `/api/rpc`, twice for each price, portfolio, NFT and positions
  request. A home page load is up to about 200 hits in its first 10 seconds.
- A relayed send: about 15.

## If it stops (down, or over its plan's limit)

- **Relayed sends fail.** The relay needs its locks and counts.
- Reads and balances keep working: the limits let everyone through when the store doesn't answer.

## Reading usage

With the read-only key, over REST (POST a JSON command to `UPSTASH_URL`, `Authorization: Bearer <read-only key>`):

- `["GET","iws:rpc:site:2026-12-01"]`: that day's chain reads, weighted (UTC day).
- `["DBSIZE"]`: how many keys.
- `INFO` is refused for the read-only key.

Seen: 9,382 on 11-30. 13,106 by mid-morning 12-01, the day xdai.io was tweeted.

The per-IP read limits live in the store too and change in seconds, no deploy (`lib/rpcWatch.ts`):
`SET iws:rpc:limits '{"min":2000,"hour":24000,"day":120000}'`.
