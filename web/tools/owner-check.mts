// Who still speaks for a wallet (lib/passkeyOwns.ts `decide`): no app, no network.
//   npx tsx --conditions=react-server tools/owner-check.mts
import { decide } from "../lib/passkeyOwns";
import { isLocalHost } from "../lib/local";
let bad = 0;
const ok = (c: boolean, m: string) => {
  console.log((c ? "PASS " : "FAIL ") + m);
  if (!c) bad++;
};
// the first signer
ok(decide(true, { 8453: "none", 1: "none" }) === "yes", "a wallet deployed nowhere is its first signer's");
ok(decide(true, { 8453: "owner", 1: "owner" }) === "yes", "the first signer, a signer everywhere");
ok(decide(true, { 8453: "none", 1: "not" }) === "no", "replaced on Ethereum, not on Base: out (review 12-12)");
ok(decide(true, { 8453: "owner", 1: "not" }) === "no", "replaced on Ethereum, then the first setup deployed on Base: still out");
ok(decide(true, { 8453: "none", 1: "unknown" }) === "unknown", "a failed read is not 'not deployed'");
ok(decide(true, { 8453: "unknown", 1: "not" }) === "no", "dropped anywhere is out, whatever else failed");
// a later signer
ok(decide(false, { 8453: "owner", 1: "none" }) === "yes", "a new signer on Base");
ok(decide(false, { 8453: "owner", 1: "not" }) === "yes", "Base decides: recovered on Base, not yet on Ethereum");
ok(decide(false, { 8453: "not", 1: "owner" }) === "no", "Base decides: a signer only on another network");
ok(decide(false, { 8453: "unknown", 1: "owner" }) === "unknown", "Base unread: try again");
ok(decide(false, { 8453: "none", 1: "owner" }) === "yes", "off Base: a signer on the one network it is on");
ok(decide(false, { 8453: "none", 1: "owner", 10: "not" }) === "no", "off Base: every network must list it");
ok(decide(false, { 8453: "none", 1: "owner", 10: "unknown" }) === "unknown", "off Base: one unread, try again");
ok(decide(false, { 8453: "none", 1: "none" }) === "no", "a stranger to a wallet deployed nowhere");
// a copy on your own computer, by its exact name
for (const h of ["localhost", "127.0.0.1", "local.instantwallet.io"]) ok(isLocalHost(h), `${h} is a local copy`);
for (const h of ["local.evil.com", "localhost.evil.com", "instantwallet.io", "xlocalhost", "local.instantwallet.io.evil.com"]) ok(!isLocalHost(h), `${h} is not`);
process.exit(bad ? 1 : 0);
