#!/bin/bash
# Run the whole Instant Wallet on this Mac at https://local.instantwallet.io (README: "Run it fully local").
# instantwallet.io itself is never touched: only the name local.instantwallet.io points at this computer.
#
#   ./run-local.sh            set up what's missing, build, run. Ctrl+C stops it.
#   ./run-local.sh --install  keep it running in the background, and start it at login (--uninstall: stop that)
#   ./run-local.sh --remove   take local.instantwallet.io out of /etc/hosts (and --uninstall)
#
# The first run asks for your Mac password twice (the certificate, the hosts line), for your own node, and for an
# Alchemy key (not needed with a node: Enter skips it).
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"

NAME=local.instantwallet.io
DIR="$HOME/.instantwallet-local"
# Next.js sends usage counts to Vercel by default: not from your computer
export NEXT_TELEMETRY_DISABLED=1
ENV=web/.env.local
PORT="${IW_PORT:-3000}"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

# --install: start it now and every time you log in, in the background (a LaunchAgent). Its log: ~/.instantwallet-local/run.log
LABEL=io.instantwallet.local
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
uninstall() { launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true; rm -f "$PLIST"; }
if [ "${1:-}" = "--install" ]; then
  grep -qE '^(ALCHEMY_API_KEY=.|RPC_URL_)' "$ENV" 2>/dev/null && [ -f "$DIR/$NAME.pem" ] || { echo "Run ./run-local.sh once first (it asks for your password, and your node or an Alchemy key)."; exit 1; }
  uninstall
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$PWD/run-local.sh</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>NO_OPEN</key><string>1</string>
    <key>IW_PORT</key><string>$PORT</string>
    <key>IW_APPS_PORT</key><string>${IW_APPS_PORT:-4174}</string>
    <key>IW_APPS</key><string>${IW_APPS:-}</string>
    <key>PATH</key><string>$(dirname "$(command -v node)"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$DIR/run.log</string>
  <key>StandardErrorPath</key><string>$DIR/run.log</string>
</dict></plist>
PL
  # the copy in this window, if any, makes way
  pkill -f "next start -p $PORT" 2>/dev/null || true
  pkill -f "local-ssl-proxy@2.0.5 --source 443" 2>/dev/null || true
  pkill -f "local-ssl-proxy@2.0.5 --source ${IW_APPS_PORT:-4174}" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "Installed. It starts now (a few minutes the first time) and every time you log in: https://$NAME"
  echo "Log: $DIR/run.log. Stop it for good: ./run-local.sh --uninstall"
  exit 0
fi
if [ "${1:-}" = "--uninstall" ]; then
  uninstall
  echo "It won't start at login any more, and it's stopped."
  exit 0
fi

if [ "${1:-}" = "--remove" ]; then
  uninstall
  sudo sed -i '' "/$NAME/d" /etc/hosts && sudo dscacheutil -flushcache
  echo "Removed $NAME from /etc/hosts."
  exit 0
fi

# 1. tools: Homebrew, Node 20+, mkcert
command -v brew >/dev/null || { echo "Install Homebrew first: https://brew.sh, then run this again."; exit 1; }
command -v node >/dev/null || { say "Installing Node"; brew install node; }
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] || { echo "Node 20 or newer needed: brew upgrade node"; exit 1; }
command -v mkcert >/dev/null || { say "Installing mkcert"; brew install mkcert; }
command -v git >/dev/null || { say "Installing git"; brew install git; }

# 2. a certificate this Mac trusts, for local.instantwallet.io
say "Trusting your own certificate (may ask for your Mac password)"
mkcert -install
mkdir -p "$DIR"
[ -f "$DIR/$NAME.pem" ] || (cd "$DIR" && mkcert "$NAME")

# 3. local.instantwallet.io → this computer
if ! grep -q "$NAME" /etc/hosts; then
  say "Pointing $NAME at this computer (asks for your Mac password)"
  echo "127.0.0.1 $NAME" | sudo tee -a /etc/hosts >/dev/null
  sudo dscacheutil -flushcache
  sudo killall -HUP mDNSResponder 2>/dev/null || true
fi

# 4. your own node, if you run one: it carries the chain reads and your relay's sends. With one, nothing below
# needs Alchemy on its network
if ! grep -q '^RPC_URL_' "$ENV" 2>/dev/null && [ -t 0 ]; then
  GUESS=""
  for u in http://127.0.0.1:8545 http://localhost:8545; do
    curl -sf -m 2 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "$u" >/dev/null && { GUESS=$u; break; }
  done
  say "Your own node? Paste its URL, or press Enter to use Alchemy.${GUESS:+ (Found one at $GUESS: type y to use it.)}"
  read -r -p "Node URL: " NODE
  [ "$NODE" = "y" ] && NODE=$GUESS
  if [ -n "$NODE" ]; then
    HEX=$(curl -sf -m 5 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "$NODE" | grep -oE '"result":"0x[0-9a-fA-F]+"' | grep -oE '0x[0-9a-fA-F]+' || true)
    if [ -n "$HEX" ]; then
      echo "RPC_URL_$((HEX))=$NODE" >> "$ENV"
      echo "Using your node for network $((HEX))."
    else
      echo "That node didn't answer. Add it later in web/.env.local as RPC_URL_<chainId>=<url>."
    fi
  fi
fi

# 4b. an Alchemy key (free): needed with no node. With a node it only adds the networks you have no node for, and
# Enter skips it (an empty ALCHEMY_API_KEY= line is kept, so it isn't asked again)
if ! grep -q '^ALCHEMY_API_KEY=' "$ENV" 2>/dev/null || { ! grep -q '^ALCHEMY_API_KEY=.' "$ENV" 2>/dev/null && ! grep -q '^RPC_URL_' "$ENV" 2>/dev/null; }; then
  if grep -q '^RPC_URL_' "$ENV" 2>/dev/null; then
    if [ -t 0 ]; then
      say "An Alchemy key, for the networks you have no node for? Paste it, or press Enter for your node only."
      read -r -p "Alchemy key: " KEY
      echo "ALCHEMY_API_KEY=$KEY" >> "$ENV"
    fi
  else
    say "No node, so an Alchemy key is needed: sign in at https://dashboard.alchemy.com, create an app, copy its API key."
    read -r -p "Paste it here: " KEY
    [ -n "$KEY" ] || { echo "No node and no key, stopping."; exit 1; }
    # a line left empty by an earlier run goes
    [ -f "$ENV" ] && sed -i '' '/^ALCHEMY_API_KEY=$/d' "$ENV"
    echo "ALCHEMY_API_KEY=$KEY" >> "$ENV"
  fi
fi

# 4c. the transaction words (clear signing): your own copies of the EF registry and ours, updated each run when online
say "Getting the transaction words (clear signing)"
for r in ethereum/clear-signing-erc7730-registry clawdbotatg/clear-descriptors; do
  d="$DIR/${r#*/}"
  if [ -d "$d" ]; then
    (git -C "$d" fetch -q --depth 1 origin HEAD && git -C "$d" reset -q --soft FETCH_HEAD) || echo "Couldn't update ${r#*/} (offline?); using the copy you have."
  else
    git clone -q --depth 1 --no-checkout "https://github.com/$r.git" "$d" || echo "Couldn't get ${r#*/}; the words come from GitHub instead."
  fi
done
CLEAR=""
[ -d "$DIR/clear-signing-erc7730-registry" ] && [ -d "$DIR/clear-descriptors" ] && CLEAR="CLEAR_REGISTRY_DIR=$DIR/clear-signing-erc7730-registry CLEAR_OURS_DIR=$DIR/clear-descriptors"
# and what a wedgie shows when it signs: wedgie.dev/clear, only that folder of wedgie-dev (about 300 MB the first time)
W="$DIR/wedgie-clear"
if [ -d "$W" ]; then
  (git -C "$W" fetch -q --depth 1 origin HEAD && git -C "$W" reset -q --hard FETCH_HEAD) 2>/dev/null || echo "Couldn't update the wedgie's words (offline?); using the copy you have."
else
  say "Getting the wedgie's words (about 300 MB, once)"
  { git clone -q --depth 1 --filter=blob:none --no-checkout https://github.com/clawdbotatg/wedgie-dev.git "$W" &&
    git -C "$W" sparse-checkout set --no-cone '/public/clear/' '!/public/clear/screens/' &&
    git -C "$W" checkout -q; } || { rm -rf "$W"; echo "Couldn't get them; a wedgie reads them from wedgie.dev instead."; }
fi
[ -d "$W/public/clear" ] && CLEAR="$CLEAR WEDGIE_CLEAR_DIR=$W/public/clear"

# 4d. your own indexer (github.com/clawdbotatg/iw-indexer): coins and prices from your node, not Alchemy, on the
# networks you have a node for: set in Settings → Balances and prices (kept by the indexer), each RPC_URL_<chainId>
# in web/.env.local, and an Ethereum node on this computer (127.0.0.1:8545) found by itself. The history search
# goes to your node too when it can do it (asked below: a wide search, and logs from half the chain ago). A node
# that can't (a light client: 512 blocks at a time; a node that threw old logs away) has it done by Alchemy
# (LOGS_URL_<chainId>), if there is a key. Always started (with no node it reads nothing: Alchemy, until one is set). Needs Node 22.18+.
IXDIR="$DIR/iw-indexer"
IX=""
IXENV="$( (grep '^RPC_URL_' "$ENV" 2>/dev/null || true) | xargs)"
if ! grep -q '^RPC_URL_1=' "$ENV" 2>/dev/null && curl -sf -m 2 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' http://127.0.0.1:8545 | grep -q '"result":"0x1"'; then
  IXENV="$IXENV RPC_URL_1=http://127.0.0.1:8545"
  echo "Found your Ethereum node at 127.0.0.1:8545: your indexer reads from it."
fi
AK="$( (grep '^ALCHEMY_API_KEY=' "$ENV" || true) | tail -1 | cut -d= -f2-)"
# can this node search history by itself? A search 5,000 blocks wide must be answered, and three blocks from half
# the chain ago must still have their logs.
ask() { curl -sf -m 20 -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$2\",\"params\":$3}" "$1"; }
searches() {
  local head h
  head=$(ask "$1" eth_blockNumber '[]' | grep -oE '"result":"0x[0-9a-fA-F]+"' | grep -oE '0x[0-9a-fA-F]+') || return 1
  h=$((head))
  [ "$h" -gt 10000 ] || return 0
  ask "$1" eth_getLogs "[{\"fromBlock\":\"$(printf '0x%x' $((h - 5000)))\",\"toBlock\":\"$(printf '0x%x' "$h")\",\"address\":\"0x000000000000000000000000000000000000dEaD\"}]" | grep -q '"result"' || return 1
  ask "$1" eth_getLogs "[{\"fromBlock\":\"$(printf '0x%x' $((h / 2)))\",\"toBlock\":\"$(printf '0x%x' $((h / 2 + 2)))\"}]" | grep -q '"logIndex"'
}
# your node's consensus side (its beacon API), on Ethereum and Gnosis: with it the light client in your browser
# builds its own proofs from your node and asks no prover (web/app/api/beacon). Looked for beside the node, on the
# usual ports (Lighthouse 5052, Prysm 3500, Teku 5051, Lodestar 9596, Nimbus 5052); or set BEACON_URL_<chainId>
# in web/.env.local yourself. It must serve light client data.
for kv in $IXENV; do
  id="${kv%%=*}"; id="${id#RPC_URL_}"; url="${kv#*=}"
  case "$id" in 1|100) ;; *) continue;; esac
  grep -q "^BEACON_URL_$id=" "$ENV" 2>/dev/null && continue
  host="$(printf '%s' "$url" | sed -E 's#^[a-z]+://([^/:]+).*#\1#')"
  seen=""
  for port in 5052 3500 5051 9596; do
    b="http://$host:$port"
    curl -sf -m 3 --connect-timeout 1 "$b/eth/v1/node/version" >/dev/null 2>&1 || continue
    seen=1
    if curl -sf -m 5 --connect-timeout 1 "$b/eth/v1/beacon/light_client/finality_update" >/dev/null 2>&1; then
      echo "BEACON_URL_$id=$b" >> "$ENV"
      echo "Found your node's consensus side at $b: your browser proves network $id from your node, with no prover."
      seen=2; break
    fi
  done
  [ "$seen" = 1 ] && echo "Your node for network $id doesn't serve light client data (Lighthouse: --light-client-server): proofs come from Colibri's prover."
done
for kv in $IXENV; do
  id="${kv%%=*}"; id="${id#RPC_URL_}"; url="${kv#*=}"
  case "$id" in 1) net=eth;; 8453) net=base;; 10) net=opt;; 42161) net=arb;; *) net="";; esac
  if searches "$url"; then
    echo "Your node for network $id searches its own history: Alchemy isn't asked."
  elif [ -n "$net" ] && [ -n "$AK" ]; then
    IXENV="$IXENV LOGS_URL_$id=https://$net-mainnet.g.alchemy.com/v2/$AK"
    echo "Your node for network $id can't search its history (a light client, or old logs thrown away): Alchemy does that search."
  elif [ -n "$AK" ]; then
    echo "Your node for network $id can't search its history: old Activity may be missing."
  else
    echo "Your node for network $id can't search its history, and there's no Alchemy key: old Activity may be missing."
  fi
done
if node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)'; then
  if [ -d "$IXDIR" ]; then
    (git -C "$IXDIR" fetch -q --depth 1 origin HEAD && git -C "$IXDIR" reset -q --hard FETCH_HEAD) 2>/dev/null || echo "Couldn't update the indexer (offline?); using the copy you have."
  else
    say "Getting your indexer"
    git clone -q --depth 1 https://github.com/clawdbotatg/iw-indexer.git "$IXDIR" || echo "Couldn't get the indexer; coins come from Alchemy."
  fi
  [ -f "$IXDIR/package.json" ] && (cd "$IXDIR" && npm install -s --omit=dev --no-audit --no-fund) && IX=1
else
  echo "Your indexer needs Node 22.18 or newer (brew upgrade node); coins come from Alchemy for now."
fi

# 4e. your own simulator (github.com/clawdbotatg/iw-sim): what a transaction moves, before you sign it. Reads your
# nodes (RPC_<chainId>, if they have debug_traceCall), Alchemy for the rest. Prices: your indexer first, then Alchemy.
# With Settings → No external traffic on, only your nodes and your indexer. The wallet asks it first and
# sim.instantwallet.io only when it has no answer. Its key stays in iw-sim/.sim-key. Needs Node 24+.
SIMDIR="$DIR/iw-sim"
SIM=""
SIMENV=""
for kv in $IXENV; do
  id="${kv%%=*}"; id="${id#RPC_URL_}"; url="${kv#*=}"
  # a node without the debug API can't run it: that network goes to Alchemy
  if curl -sf -m 5 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"debug_traceCall","params":[{"to":"0x0000000000000000000000000000000000000000"},"latest",{"tracer":"callTracer"}]}' "$url" | grep -q '"result"'; then
    SIMENV="$SIMENV RPC_$id=$url"
  else
    echo "Your node for network $id has no debug_traceCall (turn on its debug API): your simulator uses Alchemy there."
  fi
done
if node -e 'process.exit(Number(process.versions.node.split(".")[0])>=24?0:1)'; then
  if [ -d "$SIMDIR" ]; then
    (git -C "$SIMDIR" fetch -q --depth 1 origin HEAD && git -C "$SIMDIR" reset -q --hard FETCH_HEAD) 2>/dev/null || echo "Couldn't update the simulator (offline?); using the copy you have."
  else
    say "Getting your simulator"
    git clone -q --depth 1 https://github.com/clawdbotatg/iw-sim.git "$SIMDIR" || echo "Couldn't get the simulator; sim.instantwallet.io runs your transactions."
  fi
  [ -f "$SIMDIR/server.ts" ] && { [ -n "$SIMENV" ] || [ -n "$AK" ]; } && SIM=1
else
  echo "Your simulator needs Node 24 or newer (brew upgrade node); sim.instantwallet.io runs your transactions for now."
fi

# 4g. your own positions service (github.com/clawdbotatg/iw-positions): Aave, Spark, Compound, Morpho and Uniswap v3
# positions, read from the chain, not Zerion. On Ethereum, Base, Arbitrum and Optimism: from your node where you
# have one (web/.env.local, or set in Settings: it follows your indexer), from Alchemy on the rest if there is a key.
# With Settings → No external traffic on, only your nodes. Its log: ~/.instantwallet-local/positions.log. Needs
# Node 22.18+.
PXDIR="$DIR/iw-positions"
PX=""
PXENV="$( (grep '^RPC_URL_' "$ENV" 2>/dev/null || true) | xargs)"
for pair in 1:eth 8453:base 42161:arb 10:opt; do
  id="${pair%%:*}"; net="${pair#*:}"
  case " $PXENV " in *" RPC_URL_$id="*) ;; *) [ -n "$AK" ] && PXENV="$PXENV RPC_URL_$id=https://$net-mainnet.g.alchemy.com/v2/$AK";; esac
done
if node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)'; then
  if [ -d "$PXDIR" ]; then
    (git -C "$PXDIR" fetch -q --depth 1 origin HEAD && git -C "$PXDIR" reset -q --hard FETCH_HEAD) 2>/dev/null || echo "Couldn't update the positions service (offline?); using the copy you have."
  else
    say "Getting your positions service"
    git clone -q --depth 1 https://github.com/clawdbotatg/iw-positions.git "$PXDIR" || echo "Couldn't get the positions service; positions come from Zerion if you have its key."
  fi
  [ -f "$PXDIR/package.json" ] && (cd "$PXDIR" && npm install -s --omit=dev --no-audit --no-fund) && PX=1
else
  echo "Your positions service needs Node 22.18 or newer (brew upgrade node); positions come from Zerion if you have its key."
fi

# 4f. your own copy of the apps (github.com/clawdbotatg/instant-wallet-apps): Earn, Borrow, Stake ETH, ENS, Morpho.
# Built here and served at https://local.instantwallet.io:4174: another address than the wallet's, so an app's page
# can't reach into the wallet's. They read the chain through the wallet (your node). With Settings → No external
# traffic on, the browser lets them talk to nobody else (no Morpho API, no LI.FI, no ENS index). Without it built,
# the apps come from instant-wallet-apps.vercel.app (IW_APPS=hosted ./run-local.sh: always). Its log:
# ~/.instantwallet-local/apps.log
APPSDIR="$DIR/instant-wallet-apps"
APPS_PORT="${IW_APPS_PORT:-4174}"
APPS_IN=$((APPS_PORT + 1))
APPS=""
if [ "${IW_APPS:-}" = "hosted" ]; then
  echo "IW_APPS=hosted: the apps come from instant-wallet-apps.vercel.app."
elif [ -d "$APPSDIR" ]; then
  (git -C "$APPSDIR" fetch -q --depth 1 origin HEAD && git -C "$APPSDIR" reset -q --hard FETCH_HEAD) 2>/dev/null || echo "Couldn't update the apps (offline?); using the copy you have."
else
  say "Getting your copy of the apps"
  git clone -q --depth 1 https://github.com/clawdbotatg/instant-wallet-apps.git "$APPSDIR" || echo "Couldn't get the apps; they come from instant-wallet-apps.vercel.app."
fi
if [ "${IW_APPS:-}" != "hosted" ] && [ -f "$APPSDIR/tools/serve.mjs" ]; then
  AT="$(git -C "$APPSDIR" rev-parse HEAD 2>/dev/null)"
  if [ -f "$APPSDIR/dist/index.html" ] && [ "$(cat "$DIR/apps-built" 2>/dev/null)" = "$AT" ]; then
    APPS=1
  else
    say "Building the apps"
    if (cd "$APPSDIR" && npm install --no-audit --no-fund && npm run build); then echo "$AT" > "$DIR/apps-built"; APPS=1
    else echo "The apps didn't build; they come from instant-wallet-apps.vercel.app."; fi
  fi
fi
# the wallet's own ports first: a copy already running keeps everything it has
for p in "$PORT" 443; do
  if lsof -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then echo "Port $p is in use. Stop what's on it (or IW_PORT=3001 ./run-local.sh)."; exit 1; fi
done
# An indexer, simulator, positions service or apps server left by an earlier run makes way (seen 12-01 in Free Trapper: last night's
# indexer still held port 4100, so the new one logged EADDRINUSE and ran beside it on the same database). Its
# restart loop goes first, or it would start it again.
makeway() {
  command -v lsof >/dev/null || return 0
  local pid par
  for pid in $(lsof -ti "tcp:$1" -sTCP:LISTEN 2>/dev/null); do
    par=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ' || true)
    [ -n "$par" ] && [ "$par" != 1 ] && [ "$par" != $$ ] && ps -o command= -p "$par" 2>/dev/null | grep -q "run-local.sh" && kill "$par" 2>/dev/null || true
    kill "$pid" 2>/dev/null || true
  done
  for _ in 1 2 3 4 5 6 7 8 9 10; do lsof -ti "tcp:$1" -sTCP:LISTEN >/dev/null 2>&1 || return 0; sleep 0.5; done
  return 0
}
[ -n "$IX" ] && makeway 4100
[ -n "$SIM" ] && makeway 8645
[ -n "$PX" ] && makeway 4200
[ -n "$APPS" ] && makeway "$APPS_IN"
# a busy port never stops the wallet: the apps come from the hosted copy then
if [ -n "$APPS" ]; then
  for p in "$APPS_PORT" "$APPS_IN"; do
    if lsof -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then
      echo "Port $p is in use, so the apps come from instant-wallet-apps.vercel.app (another port: IW_APPS_PORT=4274 ./run-local.sh)."
      APPS=""
    fi
  done
fi

# 5. build
# build only when the code changed since the last build (git's commit and any edits)
# the apps' address is built into the page, so a change of it is a new build
[ -n "$APPS" ] && export NEXT_PUBLIC_APPS_URL="https://$NAME:$APPS_PORT"
STAMP="$(git rev-parse HEAD 2>/dev/null)-$({ git diff HEAD -- web; git ls-files -o --exclude-standard -z -- web | xargs -0 cat; } 2>/dev/null | shasum | cut -c1-12)${APPS:+-apps$APPS_PORT}"
if [ -f web/.next/BUILD_ID ] && [ "$(cat "$DIR/built" 2>/dev/null)" = "$STAMP" ]; then
  say "Already built"
else
  say "Building (a few minutes the first time)"
  (cd web && npm install --no-audit --no-fund && npm run build)
  echo "$STAMP" > "$DIR/built"
fi

# 6. run: the app on $PORT, https on 443 in front of it
say "Starting"
# the store (shared tx queue, names, limits) in a file, so a restart keeps it
(cd web && exec env IW_LOCAL=1 KV_FILE="$DIR/store.json" $CLEAR ${IX:+INDEXER_URL=http://127.0.0.1:4100} ${SIM:+SIM_URL=http://127.0.0.1:8645} ${PX:+POSITIONS_URL=http://127.0.0.1:4200} npx next start -p "$PORT") &
APP=$!
IXP=""
if [ -n "$IX" ]; then
  # started again when it stops: setting a node in Settings restarts it on that node
  (cd "$IXDIR" && while :; do env $IXENV DB="$DIR/indexer.db" INDEXER_PORT=4100 node src/main.ts; sleep 1; done) >"$DIR/indexer.log" 2>&1 &
  IXP=$!
fi
SIMP=""
if [ -n "$SIM" ]; then
  (cd "$SIMDIR" && while :; do env $SIMENV ${AK:+ALCHEMY_API_KEY=$AK} ${IX:+PRICES_URL=http://127.0.0.1:4100} NO_EXTERNAL_FILE="$DIR/no-external.json" PORT=8645 node server.ts; sleep 1; done) >"$DIR/sim.log" 2>&1 &
  SIMP=$!
fi
PXP=""
if [ -n "$PX" ]; then
  (cd "$PXDIR" && while :; do env $PXENV ${IX:+INDEXER_URL=http://127.0.0.1:4100} STATE="$DIR/positions.json" NO_EXTERNAL_FILE="$DIR/no-external.json" POSITIONS_PORT=4200 node src/main.ts; sleep 1; done) >"$DIR/positions.log" 2>&1 &
  PXP=$!
fi
APPSP=""; APPSX=""
if [ -n "$APPS" ]; then
  (cd "$APPSDIR" && while :; do env PORT="$APPS_IN" FRAMED_BY="https://$NAME" NO_EXTERNAL_FILE="$DIR/no-external.json" node tools/serve.mjs; sleep 1; done) >"$DIR/apps.log" 2>&1 &
  APPSP=$!
  npx -y local-ssl-proxy@2.0.5 --source "$APPS_PORT" --target "$APPS_IN" --cert "$DIR/$NAME.pem" --key "$DIR/$NAME-key.pem" >/dev/null 2>&1 &
  APPSX=$!
fi
npx -y local-ssl-proxy@2.0.5 --source 443 --target "$PORT" --cert "$DIR/$NAME.pem" --key "$DIR/$NAME-key.pem" >/dev/null 2>&1 &
PROXY=$!
trap '[ -n "$IXP" ] && pkill -P $IXP 2>/dev/null; [ -n "$SIMP" ] && pkill -P $SIMP 2>/dev/null; [ -n "$PXP" ] && pkill -P $PXP 2>/dev/null; [ -n "$APPSP" ] && pkill -P $APPSP 2>/dev/null; kill $APP $PROXY $IXP $SIMP $PXP $APPSP $APPSX 2>/dev/null; echo; echo "Stopped."' EXIT
trap 'exit 130' INT TERM

for _ in $(seq 1 60); do curl -sf "http://127.0.0.1:$PORT/api/version" >/dev/null && break; sleep 1; done
say "Running at https://$NAME   (Ctrl+C to stop)"
echo "Sign in with your passkey. To send: Settings → Your relay, or I'll pay the gas and execute."
[ -n "${NO_OPEN:-}" ] || open "https://$NAME" 2>/dev/null || true
wait $APP
