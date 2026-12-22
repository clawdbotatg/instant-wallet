// EXPECTATIONS.md #2 (same thing, same look, everywhere), checked in the code: anything hand-rolled that has a
// shared part in components/bits.tsx fails. Seconds, no browser. Run: node web/tools/same-check.mjs
// A new rule from Austin goes here in the same change, so it can't come back in a fourth place.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("../", import.meta.url).pathname;
const SHARED = "components/bits.tsx"; // where the shared parts live: it may draw them by hand

const RULES = [
  { re: /"✕"|>\s*✕\s*</, say: "a hand-drawn ✕: use <RemoveX>" },
  { re: /<a [^>]*className="pill[^"]*"[^>]*target="_blank"|<a [^>]*target="_blank"[^>]*className="pill/, say: "a pill out to another page: use <Eject>" }, // a big green button that opens a page (Telegram, wedgie.dev) is the action itself
  { re: /^\s*(OK|Ok|Yes|No|Approve|Confirm)\s*$|>\s*(OK|Yes|Approve|Confirm)\s*</, say: "OK/Yes/Approve/Confirm: say Done, Sign or Reject" },
  // a decision is made once (Austin 12-22: a tap and a passkey led to a second button, "Continue to Coinbase")
  { re: /\bContinue to\b|btn-green[^>]*href=\{(\w+\.(url|link)|\w*[lL]ink)\}/, say: "a link we just made, behind a second button: open its window on the first tap (EXPECTATIONS #9, lib/buy.ts)" },
  // the wallet never leaves (Austin 12-22: Coinbase opened in the wallet's tab and never sent him back)
  { re: /\bleaveFor\(|location(\.assign\(|\.href = )["'`]https?:/, say: "the wallet's own tab leaving for another site: open a window on the tap (EXPECTATIONS #9, lib/buy.ts)", skip: ["components/safe/Buy.tsx", "components/safe/BuyWindow.tsx"] },
  { re: /btn-green[^>]*>\s*(Done|Close|Cancel|Back)\b/, say: "Done/Close/Cancel/Back are white, not green" },
  { re: /\bPress [ABXY]\b|\bthe [ABXY] button\b/, say: "wedgie buttons are <GreenButton /> or 'the green button', never A/B/X/Y" },
  { re: /[>"`]\s*[+−]\{|\{get \? "\+" : "−"\}|`[+−]\$\{/, say: "money with a hand-written + or −: use <Money> (a big dollar number: <Money dollars>)" },
  { re: /\b(send|sends|sent) it (yourself|myself)\b|relay (is )?send/i, say: "a signed tx is executed, not sent" },
  // a tx on its way says Executing… (Austin 11-11: Activity's row said Sending…). A message that isn't a tx may say Sending…
  { re: /"Swapping…"/, say: "a tx on its way is 'Executing…', whatever it does (Austin 11-12: Swap said Swapping…)" },
  { re: /"Sending( to the network)?…"/, say: "a tx on its way is 'Executing…', not 'Sending…'", skip: ["components/safe/Alerts.tsx", "components/safe/Join.tsx"] }, // a Telegram test; a key sent to the wallet's owner
  // every address is <Who> (Austin 11-11, twice). "// plain text:" on the line: a string no part can go in (the passkey's name in the phone)
  { re: /\bshort\((?!.*\/\/ plain text:)(?!.*from "@\/lib\/format")/, say: "a bare short address: use <Who> (flat: one line; or <Words> for one inside a sentence; a full address in an error's words)" },
  { re: /<Blockie\b/, say: "a blockie placed by hand: use <Who>", skip: ["components/safe/Keys.tsx", "components/safe/TxPage.tsx", "components/safe/WedgieButton.tsx"] },
  { re: /\bmono\b[^>]*>\s*(new key )?\{(a|address|addr|resolved|to|owner|signer|safe|account\.\w+)\}/, say: "a bare full address: use <Who> (blockie, name)" },
  { re: /\.slice\(0, 6\)\}…/, say: "an address shortened by hand: use <Who>" },
  { re: /`\$\{(many \? )?`?\$\{n \+ 1\}\. /, say: "a tx step numbered by hand: its <SrcTag> mark goes there (kit MARKS)" },
  // every coin amount is typed the same way: dollars first, a pill to switch to the coin (Austin 11-11: Send took dollars, Swap took tokens)
  // an address box keeps only the address (Austin 11-12: a pasted "0x….", a space, words around it)
  // one address box, everywhere (Austin 11-12: adding a signer didn't look names up the way Send does)
  { re: /<input.*placeholder="[^"]*0x/, say: "an address box by hand: use <AddressInput>" },
  { re: /\bnameTyped\(|\buseAddressScan\(|\/api\/ens\?name=/, say: "a name looked up or an address scanned by hand: use <AddressInput>", skip: ["components/safe/SafeApp.tsx"] }, // /name.eth in the link: no box
  // any Safe by its address (Austin 11-23): one rule says what this browser may do with it, and one link opens it
  { re: /credentialId\s*[!=]==\s*("watch"|WATCH)/, say: "a watched wallet checked by hand: account.watch, hasPasskey(), canSign()", skip: ["lib/safe/state.ts"] },
  { re: /[`"'][^`"']*\/\?watch=/, say: "a ?watch= link: a wallet's link is /0x… or /name.eth" },
  // a link is copied, never shared (Austin 11-12: an invite showed its whole link and a Share button)
  { re: /^\s*Share\s*$|>\s*Share\s*<|navigator\.share\(\{ url/, say: "a Share button: a link is copied with <CopyLink>" },
  { re: /<AddressInput[^>]*\bbare\b/, say: "<AddressInput> has no modes: every box takes a word alone" },
  // a network is its logo and its name, everywhere (Austin 11-12: Activity had the logo, a waiting tx didn't). An asset row is the one place without: its token icon has the badge
  { re: /(?<!\$)\{chainById\([^()]*\)\?\.name\b(?!.*\/\* (in the token icon|plain text:))|<ChainIcon\b.*\?\.name\b/, say: "a network's name drawn by hand: use <Net> (logo, then name)" },
  // something new shows at once (Austin 11-12: Home re-read its waiting transactions every 5 minutes, for a limit that didn't apply)
  { re: /setInterval\(.*,\s*(\d+\s*\*\s*60_?000|[4-9]\d_?000|\d{3,}_?000)\s*\)/, say: "a list re-read slower than every 30 s: something new shows within seconds" },
  // a fee is drawn by one part, so a big one is big and yellow everywhere (Austin 12-12: "make it clear that you're spending a lot of money on gas. But don't ever stop them")
  { re: /\bfeeText\(|\bfeeWords\(/, say: "a fee drawn by hand: use <Fee> (the relay's quote) or <FeeOf> (any other fee)", skip: [SHARED, "lib/format.ts"] },
  { re: /GAS_BUDGET\[[^\]]*\]\s*\)?\s*throw|bigger than a normal/, say: "a send refused for its gas: the wallet pays for it, never stop it" },
  // found by the 11-12 look through the whole app: each was said or drawn two ways
  { re: /<ChainChip\b|<ChainIcon\b[^>]*\/>\s*$/, say: "a network as a chip, or its logo alone: use <Net> (logo, then name)", skip: ["components/safe/Apps.tsx", "components/safe/Pick.tsx", "components/safe/SafeApp.tsx", "components/safe/Keys.tsx"] }, // an app's row of logos; the picker's own icon slot; stacks of networks by their signers (Home, the signers editor's copy buttons)
  { re: /Network fee: \{|[Dd]aily budget|Instant wallet\b|hot wallet…|title="(Open in|See it on) the explorer"|"Swapped"|✓ signed/, say: "said another way elsewhere: Fee · daily limit · Instant Wallet · browser wallet · <Eject>'s own title · Executed · ✓ Signed" },
  { re: /"\$" \+|`\$\$\{\(?[\w.]+\)?\.toFixed\(|const compactUsd/, say: "dollars written by hand: usd() or compactUsd() from lib/format" },
  { re: /"(Working|Getting ready|Cancelling|Signing)…"|`(Check )?\$\{bio\(\)\}…`/, say: "a button's busy words written by hand: stageLabel(\"quote\" | \"signing\" | \"sending\")", skip: [SHARED] },
  { re: /<p className="err">\{(error|err|refused)\}/, say: "an error drawn by hand: use <ErrorLine> (an address in it is drawn as <Who>)" },
  { re: /^\s*Disconnect\s*$/, say: "a Disconnect word button: <RemoveX label=\"Disconnect\">, the red ✕ like every other row" },
  // picked by what most of the app already says (11-12): Sign on the tap that signs, recovery address, coin
  { re: /stageLabel\((stage|step)\) : (step === "unfunded" \? "Try again" : )?"(Send|Swap|Fund it)"/, say: "the tap that signs says Sign, or 'Sign to …'" },
  { re: /["`>][^"`<{]*( [Gg]uardians?\b|\b[Gg]uardians? )[^"`<{]*["`<]/, say: "'guardian' in words a user reads: say 'recovery address'", skip: ["components/safe/RecoverTool.tsx", "components/safe/SafeWelcome.tsx"] }, // code that reads getGuardians
  { re: /Execute it myself|your wallet pays the gas|I pay gas\)|^\s*Execute from my wallet|"Execute from my wallet|^\s*I'll pay the gas and execute|"I'll pay the gas and execute/, say: "said one way, on one line: <FromMine> (or FROM_MINE in a checkbox or a link). Never '(no fee, I pay gas)' on a button", skip: [SHARED] },
  // a copy on your own computer, its relay empty: every request to the relay can open Fund your relay (11-19)
  { re: /fetch\((`|")\/api\/safe\/relay/, say: "the relay asked by hand: relayJson() (lib/safe/relayFund.ts), so an empty local relay opens Fund your relay", skip: ["components/safe/FundRelay.tsx"] }, // the sheet's own look at what the relay needs
  { re: /Connect my wallet/, say: "a watched plain address executes from its own browser wallet: <MineGo>", skip: [SHARED] },
  { re: /^\s*✓ (Executed|Funded)\b|Card written ✓/, say: "a tx that ran, said by hand: <ExecutedLine href> (and <DoneBar> on a finished screen)" },
  { re: /^\s*[A-Z][^<>{}=;]* [Gg]uardians?\b/, say: "'guardian' in words a user reads: say 'recovery address'" },
  { re: /\.toLocaleString\(\)/, say: "a date written its own way: when() from lib/format (or <When> for a past time)" },
  { re: /\.toLocaleDateString\(/, say: "a past time drawn by hand: <When at> (the day, then how long ago)", skip: [SHARED] },
  { re: /<input className="grow"/, say: "a text box with no recessed box: wrap it in <div className=\"input\">" },
  { re: /"Checking what it does…"|>\s*Checking what it does…/, say: "said one way: Checking…" },
  // a network named in words on a screen is <Net> too: no name typed by hand, no browser <select> of networks
  { re: /[>"]\s*[^<>{}"]*\bon (Base|Ethereum|Gnosis|Arbitrum|Optimism|Polygon)\b|\((Base|Ethereum|Gnosis) (takes|fees)|\[\d+, "(Base|Ethereum|Gnosis)"\]|chain: "(Base|Ethereum|Gnosis)"|<select[^>]*aria-label="Network"/, say: "a network named by hand: use <Net> (logo, then name), or <ChainSelect> to pick one", skip: ["app/page.tsx", "app/layout.tsx", "app/terms/page.tsx", "app/privacy/page.tsx"] }, // the landing page's and the legal pages' prose
  { re: /\.length\}\/\{/, say: "a count as x/y: say 'x of y'" },
  // a coin's price and how much it moved (Austin 12-07): one part draws the move, green up and red down
  { re: /[+−]\$\{[^}]*\}%|"[+−]"\}[^<]*%/, say: "a price's move drawn by hand: use <Change>" },
  { re: /className="sym">\{usd\((a|b)\.price\)/, say: "a coin's own price at the size of a balance: small and gray under its name (Austin 12-07)" },
  { re: /(btn|pill)[^>]*style=\{\{[^}]*\bheight: \d/, say: "a button with its own height: two heights only, 56 and 38" },
  // every button, one place (Austin 12-09: rows that loaded pushed Sign half off the screen; a button's words were four lines)
  { re: /(btn|pill)[^>]*style=\{\{[^}]*\b(fontSize|whiteSpace|lineHeight):/, say: "a button's letters sized or wrapped by hand: <ButtonWatch> fits every button's words on one line" },
  { re: /\.scrollIntoView\(/, say: "a scroll to a button by hand: <ButtonWatch> keeps the main green button on screen", skip: ["components/safe/Keys.tsx"] }, // a confirm that opens below the fold
  { re: /inputMode="decimal"/, say: "an amount box by hand: use <AmountBox> (dollars first, switch to the coin)", skip: ["components/DropAdmin.tsx", "components/ClaimMaker.tsx"] }, // a drop's "dollars per claim" / "USDC on each": dollars only, no coin to switch to
];

const files = [];
function walk(d) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".tsx")) files.push(p);
  }
}
walk(join(root, "components"));
walk(join(root, "app"));

let bad = 0;
for (const p of files) {
  const rel = relative(root, p);
  readFileSync(p, "utf8")
    .split("\n")
    .forEach((line, i) => {
      const t = line.trim();
      if (/^(\/\/|\*|\/\*|\{\/\*)/.test(t)) return; // comments
      for (const r of RULES) {
        if ((rel === SHARED && r.say.includes("use <")) || r.skip?.includes(rel)) continue;
        if (r.re.test(line)) {
          bad++;
          console.log(`${rel}:${i + 1}  ${r.say}\n    ${t.slice(0, 140)}`);
        }
      }
    });
}
// a wallet's name is decided in one place, /api/ens: its own ENS name first, else its inst.eth name (Austin 11-12).
// And a name that gets paid is checked against where it pointed last time (<NameMoved>).
for (const p of files) {
  const rel = relative(root, p);
  const src = readFileSync(p, "utf8");
  if (/(Spending|Savings) account/.test(src)) (bad++, console.log(`${rel}  a made-up wallet name: a wallet with no name shows its address (Austin 11-12)`));
  if (/\/api\/names\?address/.test(src.replace(/`[^`]*&onchain=1`/g, "")) && rel !== "components/safe/SafeApp.tsx") (bad++, console.log(`${rel}  a wallet's name read its own way: <Who> / useName decide it (its own ENS name first)`));
  if (/\/api\/ens\?name=/.test(src) && rel !== "components/safe/SafeApp.tsx" && !/NameMoved/.test(src)) (bad++, console.log(`${rel}  a name looked up with no <NameMoved>: say so when it points somewhere new`)); // SafeApp: ?watch, never paid
}
// a tap on a coin's row: its chart over Send and over Swap (Austin 12-07)
for (const f of ["components/safe/SafeSend.tsx", "components/safe/SafeSwap.tsx"]) if (!/<CoinChart\b/.test(readFileSync(join(root, f), "utf8"))) (bad++, console.log(`${f}  no <CoinChart>: a coin's chart is over Send and Swap both`));
// a watched plain address: every screen that sends for it has the one green button (Austin 11-15)
for (const p of files) {
  const src = readFileSync(p, "utf8");
  if (/\b(ownersSend|finishOwners)\(/.test(src) && /Safe(Send|Swap|Connect)\.tsx$/.test(p) && !/<MineGo\b/.test(src)) (bad++, console.log(`${relative(root, p)}  no <MineGo>: a wallet opened to watch can't execute here from its own browser wallet`));
}
// a screen whose only thing to do is type: the box has the focus (Austin 11-16: Watch a wallet had none)
for (const [f, n] of [["components/safe/SafeWelcome.tsx", 2], ["components/safe/RecoverTool.tsx", 1], ["components/safe/SafeSend.tsx", 2], ["components/safe/SendAll.tsx", 1], ["components/safe/SafeSwap.tsx", 1], ["components/safe/Share.tsx", 1], ["components/Receive.tsx", 2], ["components/Drop.tsx", 1], ["components/DropAdmin.tsx", 1], ["components/safe/Pick.tsx", 2], ["components/safe/Limits.tsx", 1]])
  if ((readFileSync(join(root, f), "utf8").match(/\bautoFocus\b/g) || []).length < n) (bad++, console.log(`${f}  a type-in screen with no autoFocus: the box you type in has the focus`));
// ...but only a screen that is nothing but the box (Watch, Recover, a drop's code) opens a phone's keyboard. A screen
// with more on it waits for a tap: the keyboard hid what you read first (Austin 11-17)
for (const f of ["components/safe/SafeSend.tsx", "components/safe/SendAll.tsx", "components/safe/SafeSwap.tsx", "components/safe/Share.tsx", "components/safe/Limits.tsx", "components/DropAdmin.tsx"])
  if (/\bautoFocus(?!=\{openFocus\b)/.test(readFileSync(join(root, f), "utf8"))) (bad++, console.log(`${f}  autoFocus without openFocus: on a phone the keyboard waits for a tap on the box`));
// a long list on Home shows a page of it (640px), then Show all (Austin 11-12: atg.eth's coins hid the positions)
for (const p of files) {
  const src = readFileSync(p, "utf8");
  if (/"card (assets|nfts)\b/.test(src) && !/<Fold\b/.test(src)) (bad++, console.log(`${relative(root, p)}  a list card with no <Fold>: a page of it (640px), then Show all`));
}
// Send and Swap are one tap apart (Austin 11-15): both forms have <SendOrSwap> at the top
for (const f of ["components/safe/SafeSend.tsx", "components/safe/SafeSwap.tsx"])
  if (!/<SendOrSwap\b/.test(readFileSync(join(root, f), "utf8"))) (bad++, console.log(`${f}  no <SendOrSwap>: Send and Swap are one tap apart, on the same coin`));
// dark gray is the second choice (Austin 11-12): it sits beside a green, and Reject is never it.
// <CopyLink>, Switch account and the invite link's copy are dark gray on their own.
// Home's cards: dark gray, Austin 12-22 (an offer, never the one obvious thing)
const DARK_OK = [SHARED, "components/safe/Cards.tsx", "components/Receive.tsx", "components/safe/Keys.tsx"];
for (const p of files) {
  const rel = relative(root, p);
  const src = readFileSync(p, "utf8");
  if (/btn-dark|pill dark/.test(src) && !/btn-green/.test(src) && !DARK_OK.includes(rel)) (bad++, console.log(`${rel}  a dark gray button with no green one: dark gray is the second choice, else white`));
  // a copy link on the screen is the second choice: nothing else there is dark gray. <CopyLink green> is the one thing left to do, not a second choice
  // Keys.tsx: its copy link is on a pending invite, far up; the dark gray "Install the app or extension" is at the bottom under
  // the green Share button, and "Fork and run locally" under it is white (Austin 12-04)
  if (/<CopyLink(?![^>]*\bgreen\b)/.test(src) && /btn-dark|pill dark/.test(src) && rel !== SHARED && rel !== "components/safe/Keys.tsx") (bad++, console.log(`${rel}  a second dark gray button beside a copy link: the copy link is the second choice, make the other white`));
  if (/(btn-dark|pill dark)[^>]*>\s*Reject\b/.test(src)) (bad++, console.log(`${rel}  Reject is white, not dark gray`));
}
// a waiting tx's Reject always comes with its ✕ (Austin 10-31: the tx page had Reject and no ✕, Home had both)
for (const p of files) {
  const src = readFileSync(p, "utf8");
  if (/\btype Waiting\b/.test(src) && (/>\s*Reject\s*</.test(src) || /: "Reject"\s*[)}]/.test(src)))
    if (!/<RemoveX\b/.test(src)) (bad++, console.log(`${relative(root, p)}  a Reject with no <RemoveX>: a waiting tx gets both, ✕ then Reject`));
}
// Done, Close, Cancel (a form) and Back are white: red is only for destroying something (Austin 10-30). Whole buttons,
// since the tag often runs over several lines. The one red Close: an app's, top right of its frame (Austin 11-15).
const APP_FRAME = "components/safe/Apps.tsx";
const rel = p => relative(root, p);
for (const p of files) {
  const src = readFileSync(p, "utf8");
  for (const b of src.match(/<button\b(?:(?!<\/button>)[\s\S])*<\/button>/g) || [])
    if (rel(p) !== APP_FRAME && /btn-red|pill stop/.test(b) && />\s*(?:✕\s*)?(Done|Close|Cancel|Back)\s*<\/button>$/.test(b))
      (bad++, console.log(`${relative(root, p)}  a red ${b.match(/(Done|Close|Cancel|Back)\s*<\/button>$/)[1]}: closing a window is white, red only destroys`));
}
// fewest words (Austin 11-10): a settings box is its title, the box and a checkbox. No sentence that says what the
// title says, and an empty box's placeholder is its default (the address itself, or "Default …").
for (const p of files.filter(f => /Setting\.tsx$/.test(f))) {
  const src = readFileSync(p, "utf8");
  const rel = relative(root, p);
  if (/<p className="fine"/.test(src)) (bad++, console.log(`${rel}  a sentence under a settings box: the title and the box say it`));
  for (const m of src.matchAll(/placeholder=("[^"]*"|\{[^}]*\})/g))
    if (m[1].startsWith('"') && !/^"Default /.test(m[1])) (bad++, console.log(`${rel}  placeholder ${m[1]}: an empty box says its default ("Default …" or the default itself)`));
}
// Explorer above Done was a thin pill stretched across the page (Austin 11-10): <DoneBar> is Done, with the ⏏ in the sheet's top right
for (const p of files) {
  if (relative(root, p) === SHARED) continue;
  if (/<Eject\b[^\n]*\n\s*<button className="btn wide"[^>]*>\s*Done/.test(readFileSync(p, "utf8"))) (bad++, console.log(`${relative(root, p)}  Explorer above Done: use <DoneBar>`));
}
// a block explorer link is the bare ⏏ icon, never a button that says Explorer (Austin 11-12): <Eject href title />
for (const p of files) {
  if (/<Eject\b[^>]*>\s*Explorer/.test(readFileSync(p, "utf8"))) (bad++, console.log(`${relative(root, p)}  a button that says Explorer: the bare <Eject /> icon`));
}
// a tx on its way says Executing…, never Confirming… (Austin 11-12)
for (const p of files) {
  if (/["`>]Confirming…/.test(readFileSync(p, "utf8"))) (bad++, console.log(`${relative(root, p)}  "Confirming…": a tx on its way says Executing…`));
}
// a row that leaves the wallet says ↗ after its name (Austin 11-11)
for (const p of files) {
  for (const m of readFileSync(p, "utf8").matchAll(/<a\b[^>]*className="(?:asset|grow)"[^>]*target="_blank"[^>]*>[\s\S]{0,400}/g))
    if (!m[0].includes("↗")) (bad++, console.log(`${relative(root, p)}  a row that leaves the wallet: ↗ after its name`));
}
// a position opens in the app that knows it (Austin 11-20): a file that links a position's website asks appFor() first
for (const p of files) {
  const src = readFileSync(p, "utf8");
  if (/\bPosition\b/.test(src) && /href=\{\w+\.url\}/.test(src) && !/\bappFor\(/.test(src)) (bad++, console.log(`${relative(root, p)}  a position that only leaves for its website: appFor() first, our app in the frame`));
}
// a wait of ~5 s or more gets a bar: a file that sends a tx draws one (<Progress>, or <TimedBar>/<TimeBar> for a wait it only knows the length of)
for (const p of files) {
  const src = readFileSync(p, "utf8");
  if (/\b(finishOwners|ownersSend|budgetSend)\(/.test(src) && !/<(Progress|TimedBar|TimeBar)\b/.test(src)) (bad++, console.log(`${relative(root, p)}  sends a tx with no progress bar: <Progress stage chainId hash>`));
}
// a tx's stage words ("Signing…", "Executing…") are written once: stageLabel in bits.tsx
for (const p of files) {
  if (relative(root, p) === SHARED) continue;
  if (/(sending|confirming|"signing-wedgie"|signing): ["<`]/.test(readFileSync(p, "utf8"))) (bad++, console.log(`${relative(root, p)}  a tx's stage words written by hand: stageLabel(stage)`));
}
// an avatar comes through /api/avatar: the browser never loads one from its own host (which would learn who you pay)
for (const p of files) {
  if (/euc\.li|ipfs\.io|src=\{[^}]*avatarUrl/.test(readFileSync(p, "utf8"))) (bad++, console.log(`${relative(root, p)}  an avatar from its own host: /api/avatar?name=`));
}
// a coin's balance is <Proven> (Austin 11-13: faded until this browser proves it, red when the chain says otherwise):
// its numbers are drawn from the coin <Proven> hands its children ({b => usd(b.usd)}), never from the server's own.
// Claim.tsx: a drop's coins, in the claim's own wallet, not this one's. Positions.tsx: positions aren't proven (Zerion's)
for (const p of files) {
  const rel = relative(root, p);
  if ([SHARED, "components/Claim.tsx", "components/safe/Positions.tsx"].includes(rel)) continue;
  const src = readFileSync(p, "utf8");
  src.split("\n").forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)) return;
    for (const m of line.matchAll(/\b(?:usd|fmtUsd|amount|fmtAmount)\((\w+)\.(?:usd|formatted)\)/g))
      if (!new RegExp(`<Proven\\b[^>]*>\\s*\\{\\s*\\(?${m[1]}\\)?\\s*=>`).test(src))
        (bad++, console.log(`${rel}:${i + 1}  a coin's balance drawn bare: <Proven a={coin}>{b => …b.usd / b.formatted…}</Proven>\n    ${line.trim().slice(0, 140)}`));
  });
}
// something wrong is a color and an icon, never words next to it (Austin 11-13: a red row said "Doesn't match the chain")
for (const p of files) {
  if (/proven-note|Doesn(&apos;|')t match the chain/.test(readFileSync(p, "utf8"))) (bad++, console.log(`${relative(root, p)}  words next to a wrong balance: red and <ProvenMark> (the !), the words go in its sheet`));
}
// two button heights (Austin 11-11): every small one (pill, btn-sm) is as tall as a pill
{
  const css = readFileSync(root + "app/globals.css", "utf8");
  const h = c => css.match(new RegExp(`^\\.${c} \\{[^}]*height: (\\d+)px`, "m"))?.[1];
  if (h("pill") !== h("btn-sm")) (bad++, console.log(`app/globals.css  .btn-sm is ${h("btn-sm")} tall, .pill is ${h("pill")}: small buttons are one height`));
}
// fewest words that stay clear (Austin 11-16): an error is what's wrong plus the one fix, never over WORDS words,
// never "then try/tap … again" (the button is right there)
{
  const WORDS = 18;
  const all = [...files];
  (function lib(d) {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) lib(p);
      else if (p.endsWith(".ts")) all.push(p);
    }
  })(join(root, "lib"));
  for (const p of all)
    readFileSync(p, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        for (const m of line.matchAll(/(?:new Error|setErr(?:or)?|setMsg)\(\s*(["`])(.*?)\1/g)) {
          const n = m[2].replace(/\$\{[^}]*\}/g, "X").split(/\s+/).filter(Boolean).length;
          if (n > WORDS) (bad++, console.log(`${relative(root, p)}:${i + 1}  ${n} words: say it in fewer (${WORDS} at most), still clear\n    ${m[2].slice(0, 140)}`));
        }
        if (/["`>][^"`<]*\bthen (try|tap|check)\b[^"`<]*again/i.test(line.replace(/\s\/\/ .*$/, "")))
          (bad++, console.log(`${relative(root, p)}:${i + 1}  "then … again": cut it, the button is right there\n    ${line.trim().slice(0, 140)}`));
      });
}
// Home's cards (Austin 12-22: the control says it, not a sentence): one line of six words at most, two on the button
{
  const src = readFileSync(root + "components/safe/Cards.tsx", "utf8");
  const words = t => t.replace(/~?\$\{[^}]*\}/g, m => (m[0] === "~" ? "" : "X")).split(/\s+/).filter(Boolean).length;
  for (const [prop, most] of [["say", 6], ["go", 2]])
    for (const m of src.matchAll(new RegExp(`\\b${prop}=(?:\\{\`|")(.*?)(?:\`\\}|")`, "g")))
      if (words(m[1]) > most) (bad++, console.log(`components/safe/Cards.tsx  ${prop} is ${words(m[1])} words, ${most} at most: let the control say it\n    ${m[1]}`));
}
console.log(bad ? `\n${bad} not the same as everywhere else` : "same everywhere ✓");
process.exit(bad ? 1 : 0);
