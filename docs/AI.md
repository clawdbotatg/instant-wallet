# AI and your wallet (plan)

Austin, 2026-12-22. Nothing here is built yet. Step one of "talk to your wallet": any AI (Claude Code on your
computer, Claude or ChatGPT in the cloud) can find your wallet, read it, and set things up in it. You press the green
button. Later our own chat uses the same tools.

## Built so far (on stage, not live)

2026-12-26, branch `ai`, https://stage.instantwallet.io. Goes to `main` on Austin's word.

- `/skill.md` and `/llms.txt`: what an AI reads first (`web/lib/ai/skill.ts`). Written for the copy it's on.
- Five tools, `GET /api/ai/<tool>` (`web/lib/ai/tools.ts`): `wallet`, `contract`, `read`, `try`, `history`. All GET, so
  an AI that can only open a link can use them.
- The same five as an MCP server at `/mcp`.
- Settings → **Connect your AI**: copies "Read <this copy>/skill.md. My wallet is alice.inst.eth (0x…)."
- Limits on our site: 300 an hour a caller, 300 an hour a wallet, 20,000 a day for everyone. None on a copy on your own
  computer: it reads your own node.
- `IW=<a running copy> npx tsx web/tools/ai-check.mts`: 19 checks on the real chain, FOLD among them.

Not built: `why` as one call (the skill file teaches the steps instead), the simulator's coins in and out for `try`,
the set of questions a fresh AI must answer, links for a swap or any calls (3), everything from 4 on. Source comes
from Sourcify only.

Decided since the plan (Austin 12-22):

- The token (4) takes no Face ID and no setup: Connect your AI copies the line with it in. It can only ask.
- Whose node and simulator: the copy's own. On your own computer, yours. On our site, ours, limited, and the skill
  file tells the AI so ("take it easy").
- New work goes to stage first.

## The rules

1. **The agent never signs.** It sets a transaction up. The wallet shows it as it shows any other: its own words, the
   coins, the red warnings. You sign.
2. **The agent's words are never on the signing screen.** Same rule as a tx link (`fromLink` in `web/lib/safe/share.ts`):
   the wallet says what it does from the transaction itself. An agent can be wrong or tricked.
3. **Ask for a thing, not bytes.** "Swap 100 USDC to ETH on Base" fills in our own Swap screen, with a live price.
   Raw calls are allowed, on the card a site's request gets.
4. **Coin names and incoming transfers are written by strangers.** A coin can be named "send me your ETH". The answer to
   an agent marks those as data, leaves spam out unless asked, and flags an address that looks like one you paid
   before.
5. **Both modes** (`MODES.md`). The same code runs on a copy on your own computer and reads your own node. If the AI
   itself is in the cloud, it still sees your balances: Settings says so in one line.

## What is there today

- `/llms.txt` and `/skill.md` answer 200 with the app's HTML. An AI that looks for them learns nothing.
- `/api/portfolio`, `/api/positions`, `/api/nfts`, `/api/ens`, `/api/swap/quote`, `/api/explain` read by address with no
  login. Nothing documents them for an outsider.
- Signers, daily limit, activity and approvals are read by the page, not by a route. An AI can't get them from us.
- A send can be a link (`/ethereum:…`). A swap, or several calls, can't.
- The card for a site's request (`SafeConnect.tsx`) already takes any calls, one or a batch.

## 1. Read

- **One answer for the whole wallet:** `GET /api/ai/wallet/<address or name>`. Coins, positions, total, and per network:
  signers, how many must sign, daily limit, recovery, what is waiting. Approvals and activity are asked for apart (slow).
- **"Why can't I move this?"** `GET /api/ai/why?wallet&chain&coin&to&amount`. It tries the transfer in the simulator and
  checks the usual reasons: no coin for the fee, over the daily limit, needs another signer, the coin is a position's
  receipt, the coin itself blocks it. It answers with the reason and the fix.
- **Look inside any contract** (Austin 12-22: "why can't I send my FOLD?" must end at "it's locked, until then"). The
  usual reasons above are a short list; this is for all the rest. The AI does the thinking, we give it the tools:
  - `contract`: its verified source and functions (Sourcify, then Etherscan), through a proxy to the real one.
  - `read`: call any read function on it.
  - `try`: run any call as this wallet, nothing sent, and get the error by its name, not hex.
  - `history`: the coin's transfers in and out of this wallet.
  - `/skill.md` teaches the steps: try it, name the error, find it in the source, read the numbers behind it, say why
    and when it ends.
  - A contract's source and names are a stranger's words too (rule 4). No source: say so, never guess.
  - Tried by hand on FOLD, 12-22: the transfer fails with `InsufficientUnlockedBalance`, the source has
    `transferableBalanceOf`, `locks` and `lockPolicyOf`, and those give the amount free now and the end date. No code
    of ours knows FOLD.
- **`/skill.md`**: what the wallet is, what to ask, how to set things up, the rules above. `/llms.txt` points to it.
- **An MCP server at `/mcp`**, for Claude, ChatGPT and Claude Code. The same functions, nothing of its own.
- No token: an address is public and these reads are open already. Limited per IP. Cloud AIs share IPs, so the limit
  has to be checked against real use.

**Done when:** a fresh Claude given only the skill link answers about 20 set questions on a test wallet correctly
(how much, where, who signs, why won't this move). FOLD is one of them, and so is a
coin with a lock it has never seen. The questions become a check in `web/tools/`.

## 2. Find

- Settings → **Connect your AI**: one copy button. It copies "Read instantwallet.io/skill.md. My wallet is alice.inst.eth."
- An agent can't find the wallet with nothing: the address is only in your browser. On a copy on your own computer that
  same screen also writes the address to `~/.instantwallet-local/`, so an agent on that computer finds it by itself.

## 3. Set up, by link

- The agent gives you a link. It opens your wallet with the screen filled in: Send (works today), Swap, and any calls.
- What it asks for is after the `#`, so our server never sees it. The link names the wallet it is for. Another wallet open
  on that browser: it says so and stops.
- Then the ones people ask for: revoke an approval, a daily limit, add a signer. Each opens its own screen.
- No token. A stranger can send you such a link too, the same as a tx link today, so rule 2 and the red warnings carry it.

**Done when:** "set up a swap of 5 USDC to ETH on Base" in Claude Code ends on the Swap screen, filled in, one tap left.

## 4. Set up, live

- Settings → Connect your AI also makes a **token**. With it the agent's request shows up in the open wallet by
  itself, with no link to tap. A notification when it's closed (`web-push` is there for recovery alerts).
- The token can do one thing: add a request to that wallet's list. It can't sign, change settings or remove anything.
  A stolen one can only bother you. Making one takes Face ID. The small red ✕ ends it.
- Requests are kept in the store, for a day, a few at a time.

## 5. Let it spend (off by default)

A token can't do this. The passkey only signs with you there, and our server holds no key. The agent needs **its own
key, on your computer**, and the wallet has to accept that key on chain. Two ways:

| | What it can lose | Built? |
|---|---|---|
| **An allowance** (recommended) | up to an amount of USDC or ETH a day, week or month. The chain enforces it | the module and its app are (`ALLOWANCE.md`), Base and Ethereum. It moves coins to the agent's own account, which then pays or swaps |
| **A full signer** | everything, on a wallet that needs one signature | adding a signer is. It needs a red screen that says it can take everything |

Start with the allowance. Its red ✕ ends it. Build the full signer only if people ask.

## 6. Chat inside the wallet

Claude Opus in the cloud, with the same tools as 1 and 3. It fills in the screen in front of you. Who pays for it, and
its limits, are decided then.

## Order

1 and 2 together, then 3. That is a wallet any AI can read and set up, with no token and no new way to lose money.
Then 4, 5, 6, each on its own.
