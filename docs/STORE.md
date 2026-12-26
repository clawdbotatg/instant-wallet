# The store (Upstash)

Instant Wallet's server keeps its small shared state in one Upstash Redis database. The code is `web/lib/kv.ts`.
Vercel has its keys as `RELAY_KV_URL` and `RELAY_KV_TOKEN`.

## Where it is

- It is the **same database as zkllmapi's** (its nullifier store). Not a Vercel store: the keys were pasted into
  Vercel by hand on 10-05.
- The keys are kept outside this repo, as `UPSTASH_URL`, `UPSTASH_TOKEN` and `UPSTASH_READONLY_TOKEN`. Never print
  or commit them.
- The account is at console.upstash.com. Where the keys and the account's sign-in are kept is not written in this
  public repo (12-26): a session on the maintainer's machine has it in its own notes (`private/DETAILS.md`, never
  committed). Don't ask Austin to sign in.
- The plan: **pay-as-you-go** since 12-08 (Austin added a card). Before that it was free: 500,000 requests a month,
  for the wallet and zkllmapi together, and past that requests were refused until the month turned ("max requests
  limit exceeded"). It ran out on 12-08: every relayed send was refused, and the store's own words showed on the Sign
  screen. The price and any budget cap were not checked.

## What uses it

Relay locks, send counts and bans (`lib/safe/relayGuard.ts`), rate limits (`lib/limit.ts`, `lib/rpcWatch.ts`), names,
drops, alerts, the shared tx queue. The private dashboard reads it too (keys `dashx:*`).

## How often it's hit

Before 12-08 a home page load was about 200 requests in its first 10 seconds: every read through `/api/rpc` was
one, every price, portfolio, NFT and positions request two. Now (`lib/limit.ts`, `lib/rpcWatch.ts`):

- A visitor on the front page with no wallet: never.
- An open wallet: read limits are counted in each server's memory and written once every 30 seconds for each IP and
  route. A limit of 300 or under (a send, a name, mail) is still counted in the store every time, in one request.
- The shared tx queue: one request for each network Home asks about, each time it asks.
- A relayed send: about 15.

A change that asks the store on every read brings 12-08 back. Count in memory, write now and then.

## If it stops (down, or over its plan's limit)

- **Relayed sends fail**: "The relay is down. Try again later." The relay needs its locks and counts. Names, drops and
  the shared tx queue fail too ("Our server is down. Try again later.").
- The alerts bot says so on Telegram, once a day in all (`lib/kv.ts`). The mark that it was said is in Next's data
  cache, shared by every server; never in a server's memory alone (12-08: that filled Austin's Telegram).
- Reads and balances keep working: the limits let everyone through when the store doesn't answer.

## Reading usage

With the read-only key, over REST (POST a JSON command to `UPSTASH_URL`, `Authorization: Bearer <read-only key>`):

- `["GET","iws:rpc:site:2026-12-01"]`: that day's chain reads, weighted (UTC day).
- `["DBSIZE"]`: how many keys.
- `INFO` is refused for the read-only key.

Seen: 9,382 on 11-30. 13,106 by mid-morning 12-01, the day xdai.io was tweeted.

The per-IP read limits live in the store too and change within 5 minutes, no deploy (`lib/rpcWatch.ts`):
`SET iws:rpc:limits '{"min":2000,"hour":24000,"day":120000}'`.
