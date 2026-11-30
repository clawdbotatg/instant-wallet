/**
 * What is slow right now, for the yellow pill (components/NetBar.tsx): the internet, your own node (Settings → Your
 * node), or your node over Tor. A call still open past its limit, or one that took that long a moment ago, counts.
 */
export type Slow = "net" | "node" | "tor";

/** Your own node should answer in this. A read over Tor takes about 2 s warm and 12 s or more cold (measured 11-30). */
export const NODE_MS = 2500;

const open = new Map<number, { late: number; kind: Slow }>();
const last: Record<Slow, number> = { net: 0, node: 0, tor: 0 };
let n = 0;

/** A call started; it is slow after `ms`. Returns what to call when it ends. */
export function began(kind: Slow, ms: number): () => void {
  const id = ++n;
  const late = Date.now() + ms;
  open.set(id, { late, kind });
  return () => {
    open.delete(id);
    if (Date.now() >= late) last[kind] = Date.now();
  };
}

/** The slow thing to name, the nearest cause first: Tor, then your node, then the internet. */
export function slowNow(holdMs: number): Slow | null {
  const now = Date.now();
  for (const kind of ["tor", "node", "net"] as const) {
    if (now - last[kind] < holdMs) return kind;
    for (const o of open.values()) if (o.kind === kind && now >= o.late) return kind;
  }
  return null;
}
