import { NextRequest, NextResponse } from "next/server";
import { Ask, TOOLS, plain } from "@/lib/ai/tools";
import { skill } from "@/lib/ai/skill";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * `/mcp`: the wallet's AI tools (lib/ai/tools.ts) as an MCP server, for the chat apps that take one (docs/AI.md).
 * Streamable HTTP, the plain kind: one JSON-RPC message in, one JSON answer out. Nothing is kept between calls, so
 * there is no session and no stream to open. Reads only, no key.
 */
const open = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type, mcp-protocol-version, mcp-session-id, authorization", "Cache-Control": "no-store" };
const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const OPTIONS = () => new NextResponse(null, { status: 204, headers: open });
// no stream to listen on
export const GET = () => new NextResponse(null, { status: 405, headers: { ...open, Allow: "POST" } });

async function one(m: any, req: NextRequest): Promise<unknown> {
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: m.id, result });
  const no = (code: number, message: string) => ({ jsonrpc: "2.0", id: m?.id ?? null, error: { code, message } });
  if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") return no(-32600, "Not a JSON-RPC request.");
  if (m.id === undefined) return null; // a notification: nothing to answer
  switch (m.method) {
    case "initialize":
      return ok({
        protocolVersion: VERSIONS.includes(m.params?.protocolVersion) ? m.params.protocolVersion : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "instant-wallet", title: "Instant Wallet", version: "1" },
        instructions: skill(req),
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({
        tools: TOOLS.map(t => ({
          name: t.name,
          title: t.name,
          description: t.about,
          inputSchema: { type: "object", properties: Object.fromEntries(Object.entries(t.args).map(([k, v]) => [k, { type: "string", description: v }])), required: t.need },
          annotations: { readOnlyHint: true, openWorldHint: true },
        })),
      });
    case "tools/call": {
      const t = TOOLS.find(x => x.name === m.params?.name);
      if (!t) return no(-32602, `No such tool: ${m.params?.name}`);
      // every value as text, the way a link carries it (a list or a number is written out)
      const a = Object.fromEntries(Object.entries((m.params?.arguments ?? {}) as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
      const said = (v: unknown, isError = false) => ok({ content: [{ type: "text", text: JSON.stringify(v) }], isError });
      const missing = t.need.filter(k => !a[k] && !(k === "from" && a.wallet));
      if (missing.length) return said({ error: `Missing: ${missing.join(", ")}.` }, true);
      try {
        return said(plain(await t.run(a, req)));
      } catch (e: any) {
        if (!(e instanceof Ask)) console.error("mcp", t.name, e);
        return said({ error: e instanceof Ask ? e.message : "That didn't work. Try again." }, true);
      }
    }
    default:
      return no(-32601, `No such method: ${m.method}`);
  }
}

export async function POST(req: NextRequest) {
  const text = await req.text();
  if (text.length > 100_000) return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Too big." } }, { status: 413, headers: open });
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not JSON." } }, { status: 400, headers: open });
  }
  if (Array.isArray(j)) {
    const out = (await Promise.all(j.slice(0, 10).map(m => one(m, req)))).filter(Boolean);
    return out.length ? NextResponse.json(out, { headers: open }) : new NextResponse(null, { status: 202, headers: open });
  }
  const out = await one(j, req);
  return out ? NextResponse.json(out, { headers: open }) : new NextResponse(null, { status: 202, headers: open });
}
