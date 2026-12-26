// What an AI can ask about a wallet (lib/ai/tools.ts, docs/AI.md), on a running copy, against the real chain:
//   IW=http://localhost:3000 npx tsx tools/ai-check.mts        (or IW=https://stage.instantwallet.io)
// The hard case is FOLD (Austin 12-22: "why can't I send my FOLD?"): a coin with a lock no code of ours knows.
// The answer must be reachable from the tools alone: the failed send's error by name, the source, the numbers.
const IW = (process.env.IW || "http://localhost:3000").replace(/\/$/, "");
const FOLD = "0xe172e9b6cfbeeb5593bdce3f077356fdb33af904";
const HOLDER = "0x34aA3F359A9D614239015126635CE7732c18fDF3"; // holds locked FOLD until 2028-08-31
const DAO = "0xeF899e80aA814ab8D8e232f9Ed6403A633C727ec"; // dao.buidlguidl.eth: a Safe on every network
let f = 0;
const ok = (c: unknown, m: string) => { console.log(c ? "PASS" : "FAIL", m); if (!c) f++; };
const get = async (path: string) => {
  const r = await fetch(IW + path, { signal: AbortSignal.timeout(100_000) });
  return { status: r.status, type: r.headers.get("content-type") || "", cors: r.headers.get("access-control-allow-origin"), text: await r.text() };
};
const json = async (path: string) => { const r = await get(path); try { return { ...r, j: JSON.parse(r.text) }; } catch { return { ...r, j: null as any }; } };
const mcp = (body: unknown) => fetch(IW + "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(100_000) }).then(r => r.json());

const [skill, llms, tried, small, src, bal, name, dao, bad, none, plainAcct, hist, list, call, init] = await Promise.all([
  get("/skill.md"),
  get("/llms.txt"),
  json(`/api/ai/try?chain=1&from=${HOLDER}&to=${FOLD}&fn=transfer(address,uint256)&args=0x1111111111111111111111111111111111111111,100000000000000000000000`),
  json(`/api/ai/try?chain=ethereum&from=${HOLDER}&to=${FOLD}&fn=transfer(address,uint256)&args=${encodeURIComponent('["0x1111111111111111111111111111111111111111","1"]')}`),
  json(`/api/ai/contract?chain=1&address=${FOLD}`),
  json(`/api/ai/read?chain=1&to=${FOLD}&fn=transferableBalanceOf&args=${HOLDER}`),
  json(`/api/ai/read?chain=1&to=${FOLD}&fn=${encodeURIComponent("symbol()(string)")}`),
  json(`/api/ai/wallet?wallet=${DAO}`),
  json(`/api/ai/read?chain=1&to=${FOLD}`),
  json(`/api/ai/nothing`),
  json(`/api/ai/contract?chain=1&address=0x1111111111111111111111111111111111111111`),
  json(`/api/ai/history?chain=1&wallet=${HOLDER}&coin=${FOLD}`),
  mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  mcp({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read", arguments: { chain: "1", to: FOLD, fn: "lockedBalanceOf(address)(uint256)", args: [HOLDER] } } }),
  mcp({ jsonrpc: "2.0", id: 3, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "1" } } }),
]);

ok(skill.status === 200 && /markdown/.test(skill.type) && skill.text.startsWith("# Instant Wallet") && !/<html/i.test(skill.text), "/skill.md is the skill file, not the app's page");
ok(skill.text.includes(`${IW}/api/ai/wallet`) && skill.text.includes("can't sign"), "it names this copy's tools and says an AI can't sign");
ok(llms.status === 200 && llms.text.includes("/skill.md") && !/<html/i.test(llms.text), "/llms.txt points to it");
ok(skill.cors === "*" && tried.cors === "*", "any site may read them");
ok(tried.j?.ok === false && tried.j.error?.name === "InsufficientUnlockedBalance" && BigInt(tried.j.error.args?.spendable ?? 0) > 0n, "a send of locked FOLD fails with the error's own name and what can be sent");
ok(small.j?.ok === true, "a send of unlocked FOLD would work (chain by name, args as a JSON list)");
ok(src.j?.verified && src.j.name === "InterfoldToken" && src.j.reads?.some((x: string) => x.startsWith("transferableBalanceOf(")) && src.j.errors?.some((x: string) => x.startsWith("InsufficientUnlockedBalance(")), "FOLD's source: its name, its reads, its errors");
ok(/contract InterfoldToken/.test(src.j?.file?.text ?? "") && src.j.file.more, "and its own file of code, in parts");
ok(bal.j?.ok && /^\d+$/.test(bal.j.result) && BigInt(bal.j.result) > 0n, "a read by name alone: transferableBalanceOf");
ok(name.j?.result === "FOLD", "a read by full form: symbol()(string)");
const eth = dao.j?.networks?.find((n: any) => n.chainId === 1);
ok(dao.j?.kind?.includes("Safe") && eth?.kind === "Safe" && eth.signers?.length > 1 && eth.signaturesNeeded > 1, "a Safe: its signers and how many must sign");
ok(typeof dao.j?.totalUsd === "number" && dao.j.coins?.length > 0 && dao.j.coins.every((c: any) => c.usd >= 0.01 || c.address === "native"), "its coins in dollars, no unpriced coins unless asked");
ok(bad.status === 400 && /fn/.test(bad.j?.error ?? ""), "a missing value is a 400 that says which");
ok(none.status === 404, "an unknown tool is a 404");
ok(plainAcct.j?.contract === false, "a plain address is not a contract");
ok(Array.isArray(hist.j?.transfers) && hist.j.transfers.some((t: any) => t.symbol === "FOLD"), "a coin's transfers in and out");
ok(list.result?.tools?.length === 5 && list.result.tools.every((t: any) => t.inputSchema?.type === "object"), "MCP: the five tools");
ok(call.result?.isError === false && /^\d+$/.test(JSON.parse(call.result.content[0].text).result), "MCP: a call answers");
ok(init.result?.protocolVersion === "2025-06-18" && init.result.instructions?.startsWith("# Instant Wallet"), "MCP: initialize, with the skill file as its instructions");
process.exit(f ? 1 : 0);
