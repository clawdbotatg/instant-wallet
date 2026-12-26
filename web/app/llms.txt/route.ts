import { originOf } from "@/lib/ai/skill";

export const dynamic = "force-dynamic";

/** `GET /llms.txt`: where an AI that looks for one finds the wallet's skill file. */
export const GET = (req: Request) =>
  new Response(
    `# Instant Wallet\n\n> An Ethereum wallet in seconds that will last forever. No seed phrase. Social recovery. Backed by Safe.\n\nAn AI can read any Instant Wallet and help its owner with it. It can't sign or send.\n\n- [How to use it](${originOf(req)}/skill.md): the tools, the rules, how to find out why a coin won't move.\n- [MCP server](${originOf(req)}/mcp): the same tools.\n- [Source](https://github.com/clawdbotatg/instant-wallet)\n`,
    { headers: { "Content-Type": "text/plain; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=300" } },
  );
