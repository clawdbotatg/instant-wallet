# Plan: move shared transactions to the Safe Queue Service

Checked 2026-12-21: the new service takes our signers. Code not moved yet. Written 2026-11-30.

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

## What has to change

| Call | Where | Old | New |
|---|---|---|---|
| Get one | `web/lib/safe/share.ts:115` | `GET {chain}/api/v1/multisig-transactions/{hash}/` | `GET /api/v1/multisig-transactions/{hash}` |
| Propose | `web/lib/safe/share.ts:119` | `POST {chain}/api/v1/safes/{safe}/multisig-transactions/` | `POST /api/v1/multisig-transactions` |
| Confirm | `web/lib/safe/share.ts:128` | `POST {chain}/api/v1/multisig-transactions/{hash}/confirmations/` | `POST /api/v1/multisig-transactions/{hash}/signatures` |
| List pending | `web/lib/safe/share.ts:168` | `GET {chain}/api/v1/safes/{safe}/multisig-transactions/?executed=false&nonce__gte=…&ordering=nonce` | `GET /api/v1/multisig-transactions/queue?safes={safe}:{chainId}&nonceOrder=asc` |
| Our proxy | `web/app/api/safe/svc/route.ts:17`, `:18`, `:56` | allows `tx-service/` paths only | also allow the `queue/` paths |

Line numbers are from main on 2026-11-30.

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

Still to check:

1. **The approvals scan.** `web/lib/safe/approvals.ts` lists executed transactions from
   `safes/{owner}/multisig-transactions/?executed=true`. The guide lists that path as moved, and says executed history
   stays on the old service. `all-transactions` stays and has the calldata: read that instead.
2. **Safe's service off.** Block `/api/safe/svc` and see that sharing still works through our own queue.

## Steps

1. Do the two checks left above.
2. `web/app/api/safe/svc/route.ts`: allow the queue paths.
3. `web/lib/safe/share.ts`: the four calls in the table, and read the new answer shape.
4. `web/tools/share-check.mts`: move it too, then run it.
5. Update `docs/WEDGIE-SAFE.md` (lines 106–109 describe the old calls) and `docs/MULTI-SIGNER.md`.
6. Ship, then check a real proposal shows up in Safe{Wallet} and one made there shows up here.

wedgie.dev/safe has the same work and one more call (delete): its plan is `docs/PLAN-SAFE-QUEUE.md` in
wedgie-dev. Do that one first.

## Learn more

- Migration guide (every endpoint and field): https://docs.safe.global/core-api/safe-queue-service-migration
- Queue Service overview: https://docs.safe.global/core-api/safe-queue-service-overview
- Safe's announcement: https://safe.global/blog/new-queue-service-multichain-by-default
- Safe's own SDK doing the split: https://github.com/safe-global/safe-core-sdk/pull/1454
- Another project's move, small and readable: https://github.com/banteg/brownie-safe/pull/78
- API keys and plan: https://developer.safe.global
- The email: "Action required: migrate to the Safe Queue Service by 19 January 2027", from pro@safe.global,
  2026-11-24, in Austin's ethereum.org inbox.
