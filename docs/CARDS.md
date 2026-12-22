# Cards on Home (12-22: card 2 is built, on stage; card 1 is a plan)

Code: `web/components/safe/Cards.tsx`. Test: `web/tools/cards-e2e.mjs`. The words are capped by `same-check`.

One small card between Deposit / Apps and the coins. It offers one thing to do onchain, on behalf of an app.
Built in: nobody can buy one, taps aren't tracked. The user pays any fee. The control says it, not a sentence
(`EXPECTATIONS.md`, Words).

## Card 1: no name yet

    (ENS logo)  [ austin        | inst.eth (free) v ]   [Set]   x
                                | .eth ($8/yr)      |

- The pulldown's .eth price is the live one for the name typed. Typing "austin.eth" picks .eth by itself.
- inst.eth: Face ID, done. .eth: opens our ENS app with the name filled in.
- A taken name says "Taken", as the pencil's box does today.
- New wallet: about 30 seconds after setup.

## Card 2: a name, not onchain

    (ENS logo)  Show atg.inst.eth in other apps   [Set onchain ~$0.05]   x

- Those words are Austin's pick (12-22). The name is the call-to-action green.
- One transaction, `setName` on ENS's reverse registrar, through the normal signing screen.
- The button has the live fee, about (Austin 12-22). No fee yet: no card.
- Only when the wallet has enough on Ethereum to pay and the fee is under $1.

## Rules

- One card at a time. None while a site is connected, a transaction waits, or a sheet is open.
- x hides it 3 days. A second x: gone for good. Either time, "Changed your mind? Apps → ENS" takes its place for 8
  seconds, a ring running out; a tap opens the app. The wallet tells the app its inst.eth name (`?name=`), or the app
  couldn't find it.
- Never on a watched wallet.

## Renames

The pencil stays for an inst.eth name set onchain, and Home and every `<Who>` show the wallet's current name
(`/api/ens`). Other apps show the old one until it's set again, so card 2 comes back for the new name.

## Order

The slot and card 2 (done), then card 1. On stage first. Later: earn on idle USDC, run your own node.
