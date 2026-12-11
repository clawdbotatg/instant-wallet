// The post-quantum wedgie's owner address, worked out here (lib/safe/pq/lean.ts pqWedgieOwner), is the one
// wedgie.dev works out (its src/safe/pqaddr.ts bothAt), which is the one on the wedgie's own screen.
//   npx tsx tools/pq-wedgie-check.mts <a checkout of wedgie-dev's src/safe>
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { keccak256, toHex } from "viem";
import { LATEST, LEAN_VERIFIER, leanKeyAddress, pqKeyFromHex, pqWedgieAt, pqWedgieOwner, slhHash } from "../lib/safe/pq/lean";

const dir = process.argv[2];
if (!dir) throw new Error("usage: pq-wedgie-check.mts <wedgie-dev/src/safe>");
const A = await import(pathToFileURL(resolve(dir, "pqaddr.ts")).href);
let bad = 0;
const same = (what: string, a: string, b: string) => {
  const ok = a.toLowerCase() === b.toLowerCase();
  if (!ok) bad++;
  console.log(ok ? "ok  " : "FAIL", what, a, ok ? "" : `!= ${b}`);
};
same("the verifier", LEAN_VERIFIER, A.VERIFIER);
for (let i = 0; i < 5; i++) {
  const h = (s: string) => keccak256(toHex(`${s} ${i}`));
  const pk = h("pk").slice(2, 38) + h("root").slice(2, 38);
  const c = { x: h("x"), y: h("y") };
  const pq = pqKeyFromHex(pk)!;
  const w = { ...c, pq };
  same(`key ${i}: its LeanKey`, leanKeyAddress(pq), A.ownerAt(pk));
  same(`key ${i}: the owner that needs both`, pqWedgieOwner(w), A.bothAt(pk, c));
  same(`key ${i}: what its second key signs`, slhHash(1, pqWedgieOwner(w), h("tx")), A.slhHash(1, A.bothAt(pk, c), h("tx")));
  if (pqWedgieAt(w, A.bothAt(pk, c))?.pq.v !== (LATEST || undefined)) (bad++, console.log("FAIL", `key ${i}: found on the newest build`));
}
if (bad) throw new Error(`${bad} failed`);
console.log("all the same");
