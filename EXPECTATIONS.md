# Expectations

What Instant Wallet must always do. If a change breaks one, it doesn't ship. In this order:

## 0. I should never see memory errors coming from the wedgie

- The highest expectation. A wedgie that runs out of memory, freezes or stops answering is a failure, on any
  transaction, from Instant Wallet or wedgie.dev.
- Short on memory, the wedgie shows less (no extras), never an error.
- Every wedgie release: test it with the memory squeezed (safechip `--frag`) and with a real Instant Wallet
  swap. A real wedgie has less memory than the virtual one.
- Never hide an error to make it go away. Find why.

## 1. You know exactly what you sign

- Every transaction says what it does in plain English. Never hex, never a function name. The one exception is
  `<Raw>`: a small "Details" link under every signing screen, closed until tapped, with the exact bytes and the hashes
  the keys sign (ERC-8213), so anyone can check them against another tool or the wedgie.
- Money out is red with a −. Money in is green with a +. Dollars next to it.
- The coins come from the simulator (iw-sim, sim.instantwallet.io), its answer checked. You can point the
  wallet at your own simulator (Settings → Simulator).
- A copy on your own computer with No external traffic on still shows the coins: the simulator on that computer
  runs it, from your node, with prices from your indexer. Never the hosted one.
- On Ethereum and Gnosis you can have this browser work the coins out itself (a light client: the node proves
  every answer). It says nothing when the proof holds. If it can't prove an answer it says so in red: never the
  unchecked answer, never the simulator instead. On our site it's on without asking, softly (11-25): the simulator
  is still asked, and its answer is shown when the proof is late or can't be had. No red line, no real wait.
- Balances on Ethereum and Gnosis are proven in this browser when the setting is on (Settings → Your node). A coin's
  numbers are faded until proven, and red, with the proven number, when our server says otherwise: a red ! by
  them opens both numbers. A network that isn't being proven (Base) is drawn as always. The total never fades, and counts a red coin at its proven number.
- Reads and transactions go to your own node on any network where you set one (Settings → Your node). Never a
  fallback to ours.
- Anything that could take everything says so in red, first: a delegatecall that isn't a plain batch, a
  module, a guard, a fallback handler; and (11-14) a new, swapped or removed signer, a change in how many must
  sign, a new recovery address. A link or a site can ask for those. `tools/intents-check.mts`,
  `tools/link-warn-e2e.mjs`.
- Standing orders (12-06) change the fallback handler, and only the wallet can, from a bar over an app that needs it (off is in Revoke; never a Settings row):
  to Safe's ExtensibleFallbackHandler,
  with CoW's ComposableCoW answering for CoW orders and nothing else. Off puts the first handler back. The relay
  sends those exact calls and no other handler change. An app still can't call into the wallet.
  `tools/repeat-check.mts`, `tools/daily-e2e.mjs`.
- Allowances (12-06) put Safe's own AllowanceModule on the wallet, and only the wallet can, the same way. It is not listed as a
  stranger. A wallet given an allowance can take that coin, up to that amount a period, with no signature.
  `tools/repeat-check.mts`, `tools/allowance-e2e.mjs`.
- What is shown is what is signed (11-13). The hash the keys sign is worked out in the wallet from the transaction
  on screen, never taken from a server or a link. A transaction that isn't whole bytes and plain numbers is refused.
  `tools/share-check.mts`.
- An approval that outlives the transaction is always said, and so is a call the wallet can't name ("Unknown call
  to …"). Only a swap's own approval, set back to 0 in the same transaction, goes unsaid. `tools/intents-check.mts`.
- A site's typed message (EIP-712) never says "moves no money": a signature can be a permit. A permit says who may
  spend what, in red. Anything else typed says it can move money. Only the fields that are signed are shown.
  `tools/typed-check.mts`.
- The wedgie shows the same thing on its own screen. Its coins come from iw-sim only (the one answer it can
  check). Turn that off (Settings → Simulator) and it shows the words, no coins, and no simulator is asked.

Where it lives: `WhatItDoes`, `<Money>`, `<Proven>`, clear-signing-safe-kit (`dangers`, `simulate`, the explainer).

## 2. Same thing, same look, everywhere

- A feature asked for in one place goes everywhere that thing shows. Never make Austin ask twice.
- Every rule below has one shared part. Use it. Never draw the thing by hand. Most are in
  `web/components/bits.tsx`; `SrcTag` is in `WhatItDoes.tsx`, `bio()` in `lib/passkey.ts`, `shownAs` and
  `wedgieHome` in `lib/safe/state.ts`.
- `node web/tools/same-check.mjs` fails on anything hand-drawn. A new rule from Austin goes into that check in the
  same change, or it comes back in a fourth place.
- Instant Wallet and wedgie.dev share their code through clear-signing-safe-kit, so both say the same.

| Thing | Always | Never |
|---|---|---|
| A coin's balance (Home's rows, the coin pickers, You have, Send everything) | `<Proven>`: faded until this browser proves it, red with the proven number and `<ProvenMark>` (the !) when the server's is wrong, as before when Settings → Your node is off (11-13) | the numbers drawn bare from the server's answer |
| Money moving | `<Money>`: out red −, in green +, dollars after in gray | a hand-written + or − |
| Leaving the wallet (explorer, Safe{Wallet}, a tx's page) | `<Eject>`: white pill (the height of every pill), new window, on the right. A block explorer is the bare icon, top right, never the word (11-12). Other places say their name (Safe ↗). A whole row that leaves (a position, a connected site) says ↗ after its name. On a finished screen `<DoneBar>`: Done, and the icon in the sheet's top right | a button that says Explorer, a hand-rolled pill link, a pill stretched across the page |
| A link to give someone (a tx for the other signers, an invite, a claim, a drop) | `<CopyLink>`: dark gray, copies. We always say Copy, never Share (11-12). The link itself is never printed | a Share button, the phone's share sheet for a link, the link written out, a pop-out |
| An address | `<Who>` (name over short address, avatar or blockie). Every one, on every screen (11-11). On one line (a headline, a button, under a QR code) it is `<Who flat>`. In an error or a tx's label: the full address in the words, drawn by `<Words>` | a bare `short(…)`, a full address in mono, one shortened by hand, a `<Blockie>` placed by hand |
| A wallet's name | ONE name: its own ENS name, else its `alice.inst.eth` name, else an old private name, else no name: just its address, and the pencil says "Add a name" (11-12). We never make one up. One lookup decides, `/api/ens`, so `<Who>` says the same everywhere. The pencil edits the name on screen (the inst.eth one; none on an ENS name). The passkey is named after it and nothing else. `docs/NAMES.md` | a second lookup that picks a name its own way, a pencil that edits another name, two names in the passkey, "Spending account" / "Savings account" anywhere |
| Paying a name | `<NameMoved>` under it: red, with where it pointed last time, when it has moved (Send, Send everything, every `<AddressInput>`) | a name looked up and paid with no check |
| A send | says who to: "Send to" and their `<Who>` (Activity, a waiting tx, signing) | "Send" alone |
| A network | `<Net>`: its logo, then its name, everywhere one is named: Activity, a waiting tx, a tx page, a sentence, a button (11-12). The one place without: an asset row, whose token icon has the network's badge. Plain words only where no picture can go (an error, a toast, a `<select>`) | the name alone, a `<ChainIcon>` and a name put side by side by hand |
| Someone else's passkey (an invited signer) | their Instant Wallet, the one they know: `<Who signer>` on `passkeyHome` (blockie, name, avatar), the signer contract as the small blockie on its corner. Small under it: "signs as 0x5fD4…", the address a wedgie's screen and the chain show. `<Who>` does it by itself wherever that signer's address turns up (`homeOf`): the invite's Sent screen, Settings' signer rows, a tx's words, the signing sheet (11-12). Only in the browser that saw the invite answered: on chain an invited passkey can't be told from a wedgie | the signer contract's address or blockie alone |
| A wedgie | its own screen's address + blockie (`shownAs`, `wedgieHome`) | its signer contract, an ENS avatar |
| An address in a tx's words | `<Words>`: each full address drawn as `<Who>` | bare hex, `short(…)` in the text |
| Where a tx step's words came from | `<SrcTag>`: the kit's `MARKS` emoji in place of the step number (🛡️ audited · ✅ our robot checked it · 🔏 EF · 📝 ours · 🛠️ our code · 🤖 robot · ⚠️ raw), same on wedgie.dev | a number, a pill, a word |
| What a tx does | `WhatItDoes` in plain words. Its line (clear signing's words) in bold `<WhatFor>` ABOVE the coins, as in Activity | hex, a function name, small text under the coins |
| Removing | `<RemoveX>`, the small red ✕. Far left when a green button follows it; else on the right. Wherever a waiting tx has Reject, it has the ✕ too (Home card, tx page) | a hand-drawn ✕, Reject alone |
| The exact bytes being signed | `<Raw>` (lib/safe/raw.ts), closed, under `WhatItDoes` and a site's message | hex anywhere else on the screen |
| The passkey | `bio()` / `<BioSigner>`: Face ID, Touch ID… for this device | "Face ID" hard-coded |
| The wedgie's buttons | `<GreenButton />`, "the green button" | A / B / X / Y |
| Typing an amount of a coin | `<AmountBox>`: dollars first, a pill switches to the coin and back (Send, Swap, Share, Request, Limits) | a box that takes tokens only, a hand-made box |
| Typing or pasting an address | ONE box, `<AddressInput>`, everywhere an address is typed: Send, the scan screen, Send everything, adding a signer or a guardian, both recover screens (11-12). It works the same in each: 0x…, a name (`nick.eth`), or a word alone (`lil` is tried as `lil.inst.eth`). The box and the cursor are never touched, so `nick` goes on to `nick.eth`; the match shows under the box with its name and address. The box keeps only the address: a dot, a space, words around it are dropped; `atg.eth.` is atg.eth (`addressIn()`, `nameIn()`). A scan pill in every one: the scanner opens as its own sheet over the page, looking like Send's scan screen (the short camera, Paste address, no WalletConnect), and closes itself with the address in the box | an `<input>` for an address by hand, a box with its own lookup, a box that swaps what you typed for a short address, a camera that opens inside the page, an error on `0x….` |
| A long list on Home (coins, positions, collectibles) | `<Fold>`: the biggest first, about a page of it (640px) faded at the bottom, then Show all N (11-12). Activity shows 6 | hundreds of coins pushing the positions a long scroll down |
| Our own apps (Earn, Borrow, Stake ETH, ENS, Morpho: the instant-wallet-apps repo) | the wallet's look (11-15): its colors and its parts (`.btn` green / dark / white, `.pill`, `.card`, the recessed `.input`, `.asset` rows, `.progress`, `<Net>`, ✓ Executed), copied from `globals.css`, drawn only in that repo's `src/ui.tsx`. Its `tools/same-check.mjs` fails when a color or a part differs from the wallet's, or on a button or box drawn by hand | an app with its own colors, a blue button, a bare `<button>` or `<input>` |
| Send and Swap | `<SendOrSwap>` at the top of both forms, in place of a title (11-15), one dark gray track, the one you are on a raised gray button in it, the other only its word, dim; no light, no added mark (12-07, 12-08: "no matter which one you have pushed, seem to kinda look the same"): a tap on a coin opens Send with it, one tap swaps that same coin, and the amount comes along | a title alone, a coin that has to be picked again |
| A coin's price | Home's row, small and gray beside the coin's name: the price, then `<Change>`: how much it moved in 24 hours, green up, red down (12-07). A tap on the row opens Send with `<CoinChart>` above `<SendOrSwap>`: the price, the move, a line over 1D, 1W, 1M or 1Y; a finger on the line reads that time. Swap keeps it. The row and the chart say the same 24 hours. A coin with no history shows its price alone and no chart. On a copy on your own computer, a network your indexer reads gets its line from the indexer alone (from the day it started), so it works with No external traffic on. `tools/chart-e2e.mjs` | the price at the size of what you hold, a move written by hand, a chart on Send opened from its own button |
| Executing from your own browser wallet | `<FromMine>`: dark gray, "I'll pay the gas and execute", one line (11-15, words 12-06: they say who pays). A checkbox or a link says the same words (`FROM_MINE`) | "(no fee, I pay gas)" on the button, a button whose words wrap to two lines |
| A wallet opened to watch (`/0x…`, `/name.eth`) that is a plain address, not a Safe | `<MineGo>` at the bottom of Send, Swap and a site's request (11-15): ONE green button, three steps: "Connect my wallet", then "Switch network to Polygon" while the wallet is on another network, then "Execute from my wallet". Connected, it says which wallet under the button ("MetaMask connected") and the network it is on, and a red ✕ left of the button disconnects. The browser wallet that holds that address executes it as plain transactions and pays the gas. No fee row | a Sign button for a passkey that isn't there |
| When something happened (Activity) | `<When>`: the day, then how long ago: "Nov 15 · 10 min ago" (11-15). It counts by itself. Past 30 days, the day alone | the day alone, a date formatted by hand |
| A wallet's signers | Under Home's balance: each group of networks with the same signers, their logos stacked, then "2 of 4" (11-15). Most money first. Only networks with coins on them, one not set up yet as what it will be (1 of 1). A watched address: only where it is a Safe on chain; a plain or 7702 account shows none | a count on the gear, one network's number shown as the wallet's, a card or a fix button for it |
| A copy on your own computer with no relay made, and a browser wallet here | That wallet executes and pays the gas (11-23): the green button, Fee says None, no relay call, no dark `<FromMine>` under it. One place decides: `selfFirst` (send.ts). A relay you made stays the default. A wallet not yet on a network still needs the relay | The Fund your relay sheet in front of someone who has MetaMask, a fee of $0.00, our site doing this |
| A copy on your own computer whose relay can't pay (empty, or not made) | Fund your relay (11-19): a tap that needs the relay opens the sheet: its address as a QR code, copy, what it has, "Send $1.00 from my wallet" (green), `<FromMine>` (dark). Funded, it closes itself and the send goes on. A fee read in the background doesn't open it: `<ErrorLine>` gets a green Fund your relay button. Every request to the relay goes through `relayJson()`. Never on our site | the node's words ("gas required exceeds allowance"), a relay request by hand |
| A tap on a position | the app that knows it, in the frame, on its network (11-20): Earn opens on that place, on Withdraw, with a link to the place's own site; a site from the Apps list (Balancer, Superfluid) opens there. One rule, `appFor()`. No app knows it: its website, ↗ after its name | the website when one of our apps can open it |
| A wallet's link | The address bar is the open wallet (11-23): `/0x…` at once, `/name.eth` once its name is known. It follows a new wallet, Switch account and sign out. A link to any Safe opens it: `/dao.buidlguidl.eth`. Paying someone is `/send/name.eth`. The old `?watch=` still opens and turns into the short one | `?watch=` in a link we make, a reload that opens another wallet than the one on screen |
| Any Safe, opened by its address | It works like your own once this browser holds one of its signers (11-23): one of its passkeys or a connected browser wallet is found by itself; else Home has **Connect** (green, as on a tx page's signer row) in place of Buy and Apps, and no Send. "Signs as" and that signer's `<Who>` at the top. Settings shows only what that Safe has: no daily limit, recovery, recovery alerts, invite link or Share unless they are on it. One rule: `canSign()`, `own()` (lib/safe/send.ts), `account.watch` | Send or Apps on a Safe you hold no signer for, recovery or a daily limit drawn on a Safe that has none, `credentialId === "watch"` checked by hand |
| A wallet you hold a recovery address for, opened by its address | One red button on Home, **Recover this wallet** (11-23), when this browser holds a recovery address: one of its own wallets, a connected browser wallet, or a signer of a Safe that is one (the DAO). Also from the owner's recovery link (`/0x…?recover=<new signer>`), then the sheet has Connect. The sheet: their new signer, the check by voice, then one card per network: Start, `Ready <date>`, Finish. A Safe's Start is a transaction on that Safe for its other signers. `/recover` stays for the rest | The button on a wallet you can't recover, Start before the voice check, a second recover screen |
| The main green button | Stays on screen (12-09): when rows that load above it push it down, the sheet or the page scrolls to it. One part does it for every screen, `<ButtonWatch>`. A button you scrolled away from is left alone | a green button half cut off at the bottom, a scroll written into one screen |
| A button's words | One line (12-09). Too long for the button: less padding, then smaller letters (13px at the least), then two small lines, never more. `<ButtonWatch>` | words that wrap to three or four lines or spill out of the button, a font size set on one button |
| A wait of ~5 s or more | a progress bar sized to it | a dead screen, an "Ask again" button |

Words:
- Something wrong is a color and an icon, never words next to it (11-13). A tap on the icon says what is wrong, in a sheet. A wrong balance: red, a red !, and the sheet has our server's number and the network's.
- Signing says **Sign**. Declining says **Reject**. Never Yes / Approve / Confirm on a signature.
- The tap that signs says **Sign**, or "Sign to …" when the screen has no question above it (Sign to swap, Sign to fund it, Sign to reject) (11-12). Never Send / Swap / Fund it on that tap.
- Running a signed tx is **Execute** (Executing…, ✓ Executed). Never send.
- A tx that ran says **✓ Executed** the same way everywhere: `<ExecutedLine>` in a card or a row, the big ✓ and "Executed" on a sheet. Never Swapped / Funded.
- A finished screen says **Done**, white (the only button, nothing to compete with). Never OK.
- The control says it, not a sentence (12-22). Before writing words, ask what on the screen could make them
  unnecessary: a pulldown, a price beside the choice, a picture, before → after. A name's box has a pulldown on its
  right, "inst.eth (free)" and ".eth ($8/yr)". Never "austin is free, austin.eth costs money". Words are what's left
  when the screen can't show it. This goes for plans and mockups too.
- Fewest words (11-10). Make it obvious with less on screen. Never a sentence that explains what the screen
  already shows.
- Say it once (11-10). The Send sheet is one line: "Send $1.00 of ETH to atg.eth?". Send, Swap and Send
  everything show the run's coins (red −, green +) and a Fee row, no sentence (`<WhatItDoes quiet>`); a danger
  or a warning brings the full card back. Never hide the coins. Never "Checked in this browser".
- Fewest words that stay clear (11-16). Never say a thing with more words than it needs, and never cut so far it
  turns cryptic. A message is what's wrong plus the one fix: "No ETH on Base for gas. Move some from Arbitrum." Not
  "then tap Execute again", not what the screen already shows, not filler ("a little", "please"). same-check
  fails an error over the word cap.
- One word per thing (11-12): **recovery address** (never guardian), **coin** (never token), **signer** (never owner or key), **daily limit** (never budget), **network** (never chain), **browser wallet** (never hot wallet), **Instant Wallet**. "Gas" only where your own browser wallet pays it.
- A fee reads the same everywhere: the coin, then dollars: "Fee 0.03 USDC ($0.03)" (`<Fee>`, `<FeeOf>` in bits.tsx). A fee of $5 or more is big and yellow: "⚠ 0.006 ETH ($21.40) · big fee" (12-12). It is only said: no send is ever refused for needing a lot of gas, by the app or the relay, when the wallet pays for it.
- A signer is shown the same in Settings and on a tx's page: the name you gave it, else what it is (Wedgie, Browser wallet).
- A working button says what `stageLabel` says: Getting the fee…, Signing…, Executing….
- Dollars are cents ($0.25), four places only under a cent. A coin worth far less still shows a price (12-14): from four zeros after the point, the zeros are counted in a small low number, then three digits: $0.0₅294 is $0.00000294. `usd()`, `tools/usd-check.mts`.
- A warning or a hint is one short line. No new buttons under it (11-20): the app does the obvious thing by itself, and
  where there is something to look at, the words are the link. An address that fails its checksum is used anyway, with
  "Checksum failed. Double-check this address." under the box.

Button colors (10-30):
- Green = the one obvious action.
- Dark gray = the second choice (11-12): the next thing someone might do after the green one (Select existing passkey, NFC card, Install the app or extension at the bottom of Settings: Share crypto green, Install dark gray, Fork and run locally white, 12-04). One per screen. Where a copy link (`<CopyLink>`) is on the screen, that is the second choice, and any other is a third: white. When copying the link is the only thing that works (the first page inside a wallet app's browser), it is green. Also Switch account.
- Red = two kinds (11-16). It ends or destroys something: remove (✕), delete, disconnect, sign out, cancel something onchain. Or it is for when something has gone wrong: Recover a wallet, Report an issue. Closing a window is not red: Back, Close, Done, Cancel (a form) are white. The one red Close (11-15): an app's, top right of its frame. On a wide screen the wallet is on the left and the app on the right. Every app in the Apps list opens there (11-15), Swap and Revoke too: never one in a sheet and the next in the frame.
- White = everything else: most buttons. Reject, `<Eject>`, Add a wedgie, Watch a wallet (the welcome, 11-15: Create wallet green, Select existing passkey dark gray, Watch a wallet white, Recover a wallet red: all four full size, never a small red pill, 11-30). The install page the same way (11-30): iPhone app green, Chrome extension dark gray, Open in this browser white, Run it locally red, all four the same size.
Button sizes (11-11):
- Two heights. The main button is 56. Every small one (a pill, `btn-sm`, `<Eject>`) is 38.

## 3. A wedgie is shown as itself

- Always the address on its own screen and that blockie (`shownAs`, `wedgieHome`), never its signer
  contract, never an ENS avatar.

## 4. One obvious green

- Green is the one thing people do next. Two greens are fine when they're in separate parts of a page. The
  other colors: #2, Button colors.
- The point is the hint (11-12): green shows what to do, dark gray the second thing, the same way on every
  screen. A rare state with two greens, or two things that matter the same and are both green, is fine.
- Green follows what's next: when the next thing changes, green moves to it. A button doesn't change color while
  it works (busy, done, failed).

## 5. Dollars first

- Show USD wherever we can. Typing an amount shows its USD value under it.

## 6. It feels alive

- The wallet is quick and never sluggish. What's on screen is what's true now.
- Something you just did shows at once: a transaction you made is in the list, a signature is counted, the coins
  you moved are read again. No wait for a timer.
- Something from outside shows within seconds: money sent to you, a signature from another device, a transaction
  someone else made. And at once when you come back to the tab.
- While you're about to sign, the numbers are live: the fee follows gas, a swap keeps getting the latest price.
- Be smart, not loud. Read what just changed (the two coins of a swap), read fast only while it matters (the
  receive code is up, a sheet is open), slow down when nobody's there, stop when the tab is hidden.
- A slow read needs a real limit: one that was checked, named in a comment next to the number. Never a slow
  number picked just in case (11-12: Home re-read its waiting transactions every 5 minutes, to save a quota it
  never touched).
- Home's balance (11-30): every 5 seconds on the networks the wallet holds coins on, every 30 seconds on all of
  them. All of them at once on a reload, back to the tab, a pull, the first touch after sitting idle, a
  transaction of yours landing, and every second while the receive code is up. So money sent to a network you hold
  nothing on shows within 30 seconds, at once on a reload. The limit: Alchemy's calls a second on our key (one read
  of all 14 networks is about 30 calls; every open Home made one every 3 seconds).
- When something outside is the slow part, a yellow pill at the top names it (11-30): "Slow internet…", "Slow node…"
  for your own node, "Slow node (Tor)…" for a .onion. A node over Tor is never a default: only an address typed
  into Settings → Your node, and saving one says "Much slower." `components/NetBar.tsx`, `lib/slow.ts`.
- The real limits today: Alchemy (calls a second on our key), Safe's service (a quota shared with wedgie.dev), Zerion (positions), LI.FI (swap
  prices, an optional key).

`node web/tools/same-check.mjs` fails on a list re-read slower than every 30 seconds.

## 7. The box you type in has the focus, when it's all there is

- A screen that is nothing but one box to type in opens with the cursor in it (11-16: Watch a wallet opened with no
  focus): Watch, Recover, a drop's code.
- A screen with more on it does not open a phone's keyboard (11-17: it makes the screen smaller and hides what you
  read first). Send, Send everything, Swap, Share, Request, the daily limit, a new drop: the keyboard waits for a tap
  on the box (`openFocus`). On a computer the cursor is still in the box, nothing is hidden there.
- A box you tapped to open (a picker's filter, a name) gets the focus.

`node web/tools/same-check.mjs` fails a type-in screen with no `autoFocus`, and one of those with no `openFocus`.

## 8. Mountain man on your own computer, finance bro on our site

- A copy on your own computer checks everything and trusts no server, by default, even when that is slow or costs
  many calls to your node (11-24). CROPS work lands there first.
- Our site and the app stay smooth: a change never adds a wait, a red screen that hangs on someone else's server, or
  node calls that eat our limits. They still do every cypherpunk thing that is free.
- A mode only picks defaults. Every switch can be flipped by hand in either mode, and stays as it was left.
  Settings → Mode.

`docs/MODES.md`, `web/lib/mode.ts`, `npx tsx web/tools/mode-check.mts`.

## 9. A decision is made once

- One tap says what someone wants. The app does everything after that by itself, up to the place where it happens. The
  next thing they touch is a new decision, never the same one again.
- So: no screen or button whose only job is to go on ("Continue to…"), and nothing asked that was already picked, by us
  or by the place we send them. Their choices go along in the link.
- Before building a flow, list its taps. For each one: what does it decide that isn't known yet? Nothing: cut it.
- When a step in the middle breaks the flow (a passkey, a slow answer, a blocked new tab), change how we get there.
  Never hand the gap to the person as another tap.
- The wallet never leaves (12-22). Another site opens in a window or a tab of its own, one they can close, with the
  wallet still behind it. Never count on the other site to send them back. A window has to open on the tap itself: work
  that comes first (a passkey) is done inside that window, on our page, which then goes on. `lib/buy.ts`, `/buy`.
- Another tap is right only when there is something new to read or agree to (what you sign, a price that moved), or
  when the browser itself won't go on without one.
- A button is named for what the person wants, in their words, not for what the app does inside. Dollars in
  is **Buy** (a bank card), never "Deposit". Someone who took the wrong door gets the right one there, dark gray: Buy
  has "Send in crypto instead", which opens Receive.

`node web/tools/same-check.mjs` fails a "Continue to" and a green button on a link we just made.

## Known gaps (2026-10-29)

- `<Money>` shows the coin first, dollars after; dollars-first not decided.
