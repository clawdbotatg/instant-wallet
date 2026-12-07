# SPHINCS-'s C13 signer, built and not changed

From github.com/nconsigny/SPHINCS- at commit `61b63f1`, folder `signers/signer-wasm` (MIT, by Nicolas Consigny).
Research code, not audited. Never edit these files: build them again.

| File | What | sha256 |
|---|---|---|
| `sphincs_c13_signer_bg.wasm` | their signer | `bbd21accce08996560bab45b5df7a832400fed724480e3e555385cbad89bc8e1` |
| `sphincs_c13_signer.js` | the glue wasm-bindgen wrote | `4740df3bd622358e99652575a6f9f7fadd471215978ef3f773ab9852cbade999` |

`c13wasm.ts` refuses a `.wasm` with another sha256.

## Build it again

```sh
git clone https://github.com/nconsigny/SPHINCS- && cd SPHINCS-/signers/signer-wasm && git checkout 61b63f1
rustup target add wasm32-unknown-unknown
cargo build --release --locked --target wasm32-unknown-unknown --lib
cargo install wasm-bindgen-cli --version 0.2.117 --locked
wasm-bindgen --target web --out-dir pkg target/wasm32-unknown-unknown/release/sphincs_c13_signer.wasm
```

Built 2026-12-07 with rustc 1.100.0 on a Mac. Another compiler may give other bytes that sign the same: then
check the signatures (below) and change the sha256 in `c13wasm.ts`.

## It signs what theirs signs

Checked 12-07 for message `0x…c0ffee13`, the key their tools make from that message:
`python script/signer.py c13 <msg>` (their Python signer) and `signer-c13 sign <msg>` (their native one) gave
the same bytes, and this file's `sign_with_keys` gave the same 3,688-byte signature. On every run,
`packages/foundry/test/safe/PQBoth.fork.t.sol` signs with this file and their verifier takes it.

## The contracts

`packages/foundry/contracts/pq/SphincsC13Code.sol` and `SphincsOwnerAccountCode.sol`: in a copy of their repo at
`61b63f1`, `forge build --use 0.8.33 src/keccak/SPHINCs-C13Asm.sol src/SphincsOwnerAccount.sol` (forge 1.7 wants
`"=0.7.6"` where their `foundry.toml` says `"0.7.6"`; nothing else changed). The owner account's code is that
build's. The verifier's is that build's with the last 32-byte compiler note swapped for the one in the code at
`0xc6f4009D4a8220527b849670431Cbde5FeD8A5F2` on Sepolia: everything before the note was already equal.
