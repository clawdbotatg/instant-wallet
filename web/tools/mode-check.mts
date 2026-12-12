/**
 * The two modes (lib/mode.ts, docs/MODES.md). The place is the mode: a copy on your own computer is mountain man
 * (proving on wherever it can be had, no switch), our site is finance bro (one Prove switch, off until turned on).
 *   npx tsx tools/mode-check.mts
 */
const mem = new Map<string, string>();
const g = globalThis as any;
g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
const at = (hostname: string) => ((g.window = { location: { hostname, origin: "https://" + hostname } }), mem.clear());

const { mode } = await import("../lib/mode");
const { provenOn, setProven } = await import("../lib/safe/proven");
const { lightOn, lightSoft, setLight, lightProver } = await import("../lib/safe/sim");
const prove = (c: number, on: boolean, prover?: string) => (setLight(c, on, prover), setProven(c, on)); // Settings → Your node → Prove

let bad = 0;
const ok = (c: boolean, what: string) => (console.log(`${c ? "✓" : "✗"} ${what}`), c || bad++);

at("instantwallet.io");
ok(mode() === "bro", "our site: finance bro");
ok(!provenOn(1) && !provenOn(100) && !lightOn(1) && !lightOn(100), "our site: nothing proven until Prove is on");
ok(lightSoft(1) && lightSoft(100) && !lightSoft(8453), "our site: the preview is proven softly (the simulator stays the fallback), not on Base");
prove(100, true);
ok(lightOn(100) && provenOn(100) && !lightSoft(100) && !provenOn(1) && lightSoft(1), "our site: Prove on Gnosis: balances and the preview, strict, that network only");
prove(100, true, "https://my.prover");
prove(100, false, "https://my.prover"); // the screen passes what is in the box
ok(!lightOn(100) && !provenOn(100) && lightSoft(100) && lightProver(100) === "https://my.prover", "our site: Prove off again: soft as before, the prover kept");
ok(!provenOn(8453) && !lightOn(8453), "Base: never (no light client)");
mem.set("iws.beacon", "[1]");
ok(!provenOn(1) && !lightOn(1), "our site: never from a node's consensus side");
at("stage.instantwallet.io");
ok(mode() === "bro", "stage: finance bro, as the site");

at("local.instantwallet.io");
ok(mode() === "mountain", "a copy on your own computer: mountain man");
ok(provenOn(1) && provenOn(100) && lightOn(1) && lightOn(100) && !lightSoft(1), "local: balances and the preview proven, strict, no switch");
mem.set("iws.light", JSON.stringify({ 1: { on: false } }));
mem.set("iws.proven.off", "[1]");
ok(provenOn(1) && lightOn(1), "local: an old switch turned off by hand counts for nothing");
mem.clear();
mem.set("iws.noext", JSON.stringify({ chains: [1] }));
ok(!provenOn(1) && !lightOn(1) && !lightSoft(1), "local, only your nodes, a node that can't prove: not proven (the prover is outside)");
setLight(1, false, "https://my.prover");
ok(lightOn(1) && provenOn(1), "…a prover of your own set: proven");
mem.clear();
mem.set("iws.noext", JSON.stringify({ chains: [1, 100] }));
mem.set("iws.beacon", "[1]");
ok(provenOn(1) && lightOn(1), "local, only your nodes, your node's consensus side: proven (no prover needed)");
ok(!provenOn(100) && !lightOn(100), "…only on that network");

at("localhost");
mem.set("iws.mode", "bro");
ok(mode() === "bro" && !provenOn(1) && !lightOn(1), "iws.mode (tests only) makes a dev server the site");

console.log(bad ? `\n${bad} failed` : "\nmodes ✓");
process.exit(bad ? 1 : 0);
