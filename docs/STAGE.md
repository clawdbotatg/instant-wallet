# Stage: try it before it's live

Austin 12-12: "try new things without yoloing straight to prod and have everything on a branch at first".

| | Stage | Live |
|---|---|---|
| Address | https://stage.instantwallet.io (and https://instant-wallet-stage.vercel.app) | https://instantwallet.io |
| Branch | `stage` | `main` |
| Deploys on | a push to `stage` | a push to `main` |

Same Vercel project (`instant-wallet-b2jn`), its Preview settings. `/api/version` says which commit is up.

## How to use it

1. Work on a branch. To show it: `git push origin <branch>:stage --force-with-lease` (stage is a scratch branch:
   whatever was last pushed is what's there).
2. Austin tries it on stage.
3. Good: merge the branch to `main`. That is the live deploy.

## What is the same as live, what is not

- **Your wallet: the same.** stage.instantwallet.io signs with the instantwallet.io passkey (`passkeyDomain`,
  `web/lib/webauthn.ts`). Real wallet, real money. On the vercel.app address a passkey is a new, separate wallet.
- **What this browser remembers: not shared.** Stage is its own site to the browser: log in with the passkey once.
- **The store, the relay key, the Alchemy key: the same as live.** A stage change that writes the store wrongly, or
  loops on a route, hurts live too. Stage is for trying screens, not for load tests.
- **Off on stage** (their keys are set for live only): drops, new names, the ops alerts to Telegram.
- **The iPhone app, the Chrome extension: live only.**
- **A local copy** is not stage: its settings show only on `./run-local.sh`, run from the branch.

## DNS

instantwallet.io's DNS is at AWS Route 53, not Vercel. stage needs one record there:
`stage  CNAME  8a89b78a9cb5f21b.vercel-dns-016.com` (what Vercel asks for; `cname.vercel-dns.com` also works).
Not added yet (12-12): until it is, use the vercel.app address.
