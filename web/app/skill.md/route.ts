import { skill } from "@/lib/ai/skill";

export const dynamic = "force-dynamic";

/** `GET /skill.md`: what an AI reads first about the wallet (lib/ai/skill.ts, docs/AI.md). */
export const GET = (req: Request) => new Response(skill(req), { headers: { "Content-Type": "text/markdown; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=300" } });
