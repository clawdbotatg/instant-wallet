import { NextRequest, NextResponse } from "next/server";
import { Ask, TOOLS, plain } from "@/lib/ai/tools";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * `GET /api/ai/<tool>?…`: what an AI can ask about a wallet (lib/ai/tools.ts, docs/AI.md; how to use them: /skill.md).
 * GET only, so anything that can open a link can ask. Reads only. Any site may read these (they hold nothing private).
 */
const open = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
export async function GET(req: NextRequest, { params }: { params: Promise<{ tool: string }> }) {
  const name = (await params).tool;
  const t = TOOLS.find(x => x.name === name);
  if (!t) return NextResponse.json({ error: `No such tool. There are: ${TOOLS.map(x => x.name).join(", ")}. Read /skill.md.` }, { status: 404, headers: open });
  const a = Object.fromEntries(req.nextUrl.searchParams);
  const missing = t.need.filter(k => !a[k] && !(k === "from" && a.wallet));
  if (missing.length) return NextResponse.json({ error: `Missing: ${missing.join(", ")}.`, args: t.args }, { status: 400, headers: open });
  try {
    return NextResponse.json(plain(await t.run(a, req)), { headers: open });
  } catch (e: any) {
    if (e instanceof Ask) return NextResponse.json({ error: e.message }, { status: e.status, headers: open });
    console.error("ai", t.name, e);
    return NextResponse.json({ error: "That didn't work. Try again." }, { status: 502, headers: open });
  }
}
