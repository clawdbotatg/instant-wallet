# Settings: fewer switches

Built 12-12, on stage (docs/STAGE.md): everything below but **one node box**. A local copy still has two: Your
node (this browser's) and the indexer's, under Balances and prices. Making them one is next.

Austin 12-11: running it locally already says "do it all here, leak nothing". So there is no mode to pick.
The place is the mode: a local copy is mountain man, the site is finance bro.

## Local copy, after

| Row | Control |
|---|---|
| Your node on (network) | URL box. The page and the indexer both use it. |
| Prover | URL box. Blank: your node proves, where it can. |
| Simulator | URL box, and "Simulate on the wedgie" |
| Your relay | as now |
| Show networks I run no node for | the one switch, off by default |

Where you run a node: balances and prices come from your indexer, everything is proven where your node can
prove, nothing leaves. No switch for any of it.

With no node at all it works like the site: there is nothing of yours to use.

## Site, after

| Row | Control |
|---|---|
| Your node on (network) | URL box |
| Prove | one switch, and the prover URL box |
| Simulator | URL box, and "Simulate on the wedgie" |

## Gone

Mode (Mountain man mode), No external traffic, From my indexer, Prove balances, Run a light client, the
indexer's own node box.

## Kept from before

- No external traffic turned off by hand becomes "Show networks I run no node for" turned on.
- Prove balances or Run a light client turned on by hand on the site becomes Prove turned on.

## The costs

- The one switch, turned on, also lets the other outside things back: swaps between networks, coin pictures not
  over Tor.
- On a local copy, proving can't be turned off by itself any more.
- A node that can't prove (no light client server): that network is not proven, since the outside prover is
  blocked. Today's rule, kept.
