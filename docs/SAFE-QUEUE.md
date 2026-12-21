# Shared transactions on the Safe Queue Service

Moved 2026-12-21. Written 2026-11-30.

## Why

Safe is removing the Transaction Service endpoints for pending transactions on **19 January 2027**.
We use them so a shared transaction also shows up in Safe{Wallet} (`web/lib/safe/share.ts`). After that date
those calls fail. Our own queue (`/api/safe/queue`) is not affected, so sharing inside Instant Wallet and
with wedgie.dev/safe should keep working. That has not been tested with Safe's service off.

Pending transactions, signatures, messages and delegates move to the Queue Service at
`https://api.safe.global/queue`. Executed history, balances and Safe details stay on the Transaction Service.
Same API key (`SAFE_API_KEY`), same networks.

Both services run now and copy writes to each other within a few seconds, so the move can ship any time
before the date.

## What changed

| Call | Where | Old | New |
|---|---|---|---|
| Get one | `web/lib/safe/share.ts:115` | `GET {chain}/api/v1/multisig-transactions/{hash}/` | `GET /api/v1/multisig-transactions/{hash}` |
| Propose | `web/lib/safe/share.ts:119` | `POST {chain}/api/v1/safes/{safe}/multisig-transactions/` | `POST /api/v1/multisig-transactions` |
| Confirm | `web/lib/safe/share.ts:128` | `POST {chain}/api/v1/multisig-transactions/{hash}/confirmations/` | `POST /api/v1/multisig-transactions/{hash}/signatures` |
| List pending | `web/lib/safe/share.ts:168` | `GET {chain}/api/v1/safes/{safe}/multisig-transactions/?executed=false&nonce__gte=…&ordering=nonce` | `GET /api/v1/multisig-transactions/queue?safes={safe}:{chainId}&nonceOrder=asc` |
| Our proxy | `web/app/api/safe/svc/route.ts:17`, `:18`, `:56` | allows `tx-service/` paths only | also allow the `queue/` paths |

Line numbers are from before the move.

Details:

- **One URL for every chain.** The chain goes in the body (`chainId`) or the query (`safes={safe}:{chainId}`).
  No trailing slashes. The `svc()` helper (`share.ts:55`) builds a per-chain path today.
- **Propose.** Send `safe`, `chainId` and a `signatures` array. Drop `sender`, `signature` and
  `contractTransactionHash`: the service works out the hash. `origin` becomes `originName` and `originUrl`.
  All signatures can go in the one call.
- **Confirm.** The body is `{ "signatures": [...] }`, owners only. It returns the new confirmations, not the
  transaction.
- **Answers.** `transactionHash` is `txHash`. `isExecuted` is gone (executed when `txHash` is set).
  `isSuccessful` is `failed`, reversed. `submissionDate` is `created`. Numbers come back as decimal strings.
  A zero address comes back as `null`. `confirmationsRequired` and `dataDecoded` are gone.
- **Errors.** 422 where the old service said 400. 409 for a transaction it already has: posting it again no
  longer adds a signature. 422, not 404, for a Safe it does not know. 503 can be temporary.
- **Limits.** `limit` defaults to 50 and stops at 100.

## What does not change

- Finding a signer's Safes (`owners/{address}/safes/`, `web/components/safe/SafeWelcome.tsx:50`).
- Our own queue, `/api/safe/queue`.
- `creation/` (`web/tools/deploy-dao.mts:27`).

## Checked (2026-12-21)

`web/tools/safe-queue-check.mts`: a throwaway 2-of-2 Safe on Base (software keys in the passkey's and the wedgie's
envelopes), every call on the real service. All passed.

- **A passkey or a wedgie as first signer:** taken. So is one adding to the other, and both in one call.
- **Copying:** one sent to the new service shows on the old one, and the other way.
- **An unknown hash** is a 404. One it already has is a 409.
- **A signature may be 2,048 bytes at most.** Ours are about 400. A post-quantum one (`pq` branch, 5,646 bytes and up)
  is refused (422): those can be shared through our own queue and the link only.
- **Delete:** a passkey or a wedgie can't ("Only EOA and ETH_SIGN signatures are supported"). We don't call it;
  wedgie.dev does.

## How it works now

- **Sharing** (`shareTx`): one call with every signature. 409 = it's there already: then each signature on its own,
  since a call with one it already has takes none of them. No read first.
- **A signature over 2,048 bytes** isn't sent there.
- **The approvals scan** (`web/lib/safe/approvals.ts`) reads `all-transactions`, which stays on the old service.
- **Taking one off our own queue** (`DELETE /api/safe/queue`) takes Safe's delete message with the new name
  (a wallet on wedgie.dev/safe: the same signature works on both) or the old one (a wedgie, our passkey).
- `web/tools/share-check.mts` covers the calls and the answers. `web/tools/safe-queue-check.mts` with `IW=` goes through a
  running copy on Base: share, sign, run, with Safe's service on and with it blocked (all passed, 2026-12-21).

## Learn more

- Migration guide (every endpoint and field): https://docs.safe.global/core-api/safe-queue-service-migration
- Queue Service overview: https://docs.safe.global/core-api/safe-queue-service-overview
- Safe's announcement: https://safe.global/blog/new-queue-service-multichain-by-default
- Safe's own SDK doing the split: https://github.com/safe-global/safe-core-sdk/pull/1454
- Another project's move, small and readable: https://github.com/banteg/brownie-safe/pull/78
- API keys and plan: https://developer.safe.global
- The email: "Action required: migrate to the Safe Queue Service by 19 January 2027", from pro@safe.global,
  2026-11-24, in Austin's ethereum.org inbox.
