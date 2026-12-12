# Verify a contract on Etherscan, every network

Every contract we deploy gets verified on Etherscan on every network it is on, and on Sourcify. A deploy is not
done until both show verified (Austin, 12-12). No one needs to be asked for a key.

## The key

Scaffold-ETH 2 ships a default Etherscan key in its own repo (scaffold-eth/create-eth, the foundry template's
`.env.example`; every Scaffold-ETH project has a copy in `packages/foundry/.env.example`). It is public and it is
an Etherscan v2 key: **one key, every network**. It is not copied into this repo: fetch it.

```sh
export ETHERSCAN_API_KEY=$(curl -s https://raw.githubusercontent.com/scaffold-eth/create-eth/main/templates/solidity-frameworks/foundry/packages/foundry/.env.example | sed -n 's/^ETHERSCAN_API_KEY=//p')
```

## Do it

Run this in the repo, at the commit, the bytes were built from, so the compiler settings are the same
(`foundry.toml`: solc version, runs, via-ir, EVM version).

```sh
ADDR=0x...                      # the deployed address
WHAT=src/Thing.sol:Thing        # file:contract
for ID in 1 8453 100 10 42161; do     # Ethereum, Base, Gnosis, Optimism, Arbitrum
  forge verify-contract $ADDR $WHAT --chain $ID --watch \
    --verifier etherscan --etherscan-api-key $ETHERSCAN_API_KEY \
    --verifier-url "https://api.etherscan.io/v2/api?chainid=$ID"
  forge verify-contract $ADDR $WHAT --chain $ID --verifier sourcify
done
```

- Constructor arguments: add `--constructor-args $(cast abi-encode "constructor(address,uint256)" 0x... 1)`.
- Deployed through a factory or the deterministic deployer (`0x4e59…956C`): the same command. Etherscan finds the
  creation code itself.
- Keep `--verifier-url`. Without it forge failed on Arbitrum (12-12: "Failed to obtain contract ABI").
- "Already verified" is a pass.

## Read it back

Don't trust the submit. Ask the explorer:

```sh
for ID in 1 8453 100 10 42161; do
  curl -s "https://api.etherscan.io/v2/api?chainid=$ID&module=contract&action=getsourcecode&address=$ADDR&apikey=$ETHERSCAN_API_KEY" \
    | python3 -c "import sys,json; r=json.load(sys.stdin)['result'][0]; print($ID, 'verified' if r['SourceCode'] else 'NOT VERIFIED', r['ContractName'], r['CompilerVersion'])"
  curl -s "https://sourcify.dev/server/v2/contract/$ID/$ADDR" | python3 -c "import sys,json; print($ID, 'sourcify', json.load(sys.stdin).get('match'))"
done
```

For the post-quantum verifier this is one command: `cd web && npx tsx tools/pq-out-check.mts`.

## Sourcify has nothing after forge said "already verified"

Seen 12-12 with `Ensure` (this repo's `foundry.toml` has an `[etherscan]` block). Send it to Sourcify yourself:

```sh
forge verify-contract $ADDR $WHAT --chain 1 --show-standard-json-input > std.json
jq -n --slurpfile s std.json --arg v 0.8.28+commit.7893614a --arg w "$WHAT" \
  '{stdJsonInput:$s[0], compilerVersion:$v, contractIdentifier:$w}' > req.json
for ID in 1 8453 100 10 42161; do
  curl -s -X POST -H 'Content-Type: application/json' --data-binary @req.json "https://sourcify.dev/server/v2/verify/$ID/$ADDR"
done
```

The compiler version is in `out/Thing.sol/Thing.json` (`.metadata.compiler.version`). Wait a minute, read it back.

## In a Scaffold-ETH project

`yarn verify --network <name>` does the same with that key (foundry: `script/VerifyAll.s.sol`; hardhat:
`etherscan-verify`).

## A network Etherscan doesn't cover

Use Sourcify (above), and the network's own Blockscout:
`--verifier blockscout --verifier-url https://<its blockscout>/api`.
