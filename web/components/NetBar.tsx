"use client";

import { useEffect, useState } from "react";
import { NODE_MS, type Slow, began, slowNow } from "@/lib/slow";

/**
 * A yellow pill at the top when the internet is the slow part, not us (Austin 11-06: a send's green bar crawled on bad
 * wifi and they blamed the wallet). Watches every fetch (RPC, our API): one still open after SLOW_MS, or one that
 * took that long in the last HOLD_MS, shows "Slow internet". Offline shows "No internet".
 * A call that's slow on our side by design gets longer before it counts (`slowAfter`): a swap quote asks LI.FI
 * (6–15 s), a relayed send or a drop claim waits its turn and then for the network (up to 60 s). The quick reads
 * around them (the chain every few seconds) still say when the internet is slow.
 * Your own node (Settings → Your node) is named when it is the slow part (Austin 11-30: a node over Tor made every
 * screen wait and nothing said why): "Slow node…", or "Slow node (Tor)…" for a .onion (lib/tor.ts reports those,
 * they don't go through fetch). It counts after NODE_MS.
 */
const SLOW_MS = 5000;
const HOLD_MS = 8000;

/** How long this call may take before it means slow internet. */
function slowAfter(input: unknown, init?: RequestInit): number {
  try {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : ((input as Request)?.url ?? "");
    const path = new URL(url, location.origin).pathname;
    const post = (init?.method ?? (input as Request)?.method ?? "GET").toUpperCase() === "POST";
    if (path === "/api/swap/quote") return 30_000;
    if (path === "/api/positions") return 25_000; // your own service reads a new wallet's whole history first
    if (post && (path === "/api/safe/relay" || path === "/api/drop" || path === "/api/drop/admin")) return 75_000;
  } catch {}
  return SLOW_MS;
}

/** Your own nodes' addresses (Settings → Your node, `iws.rpc`), read at most every few seconds. */
let nodes: string[] = [];
let nodesAt = 0;
function isNode(input: unknown): boolean {
  try {
    if (Date.now() - nodesAt > 3000) {
      nodesAt = Date.now();
      nodes = Object.values(JSON.parse(localStorage.getItem("iws.rpc") || "{}") || {}).map(String);
    }
    if (!nodes.length) return false;
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : ((input as Request)?.url ?? "");
    return nodes.some(u => url.startsWith(u));
  } catch {
    return false;
  }
}

let patched = false;

function patch() {
  if (patched || typeof window === "undefined") return;
  patched = true;
  const real = window.fetch.bind(window);
  window.fetch = (async (...args: Parameters<typeof fetch>) => {
    const done = isNode(args[0]) ? began("node", NODE_MS) : began("net", slowAfter(args[0], args[1]));
    try {
      return await real(...args);
    } finally {
      done();
    }
  }) as typeof fetch;
}

const WORDS: Record<Slow, string> = { net: "Slow internet…", node: "Slow node…", tor: "Slow node (Tor)…" };

export function NetBar() {
  const [state, setState] = useState<"ok" | Slow | "offline">("ok");
  useEffect(() => {
    patch();
    const tick = () => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return setState("offline");
      setState(slowNow(HOLD_MS) ?? "ok");
    };
    const i = setInterval(tick, 1000);
    addEventListener("online", tick);
    addEventListener("offline", tick);
    return () => {
      clearInterval(i);
      removeEventListener("online", tick);
      removeEventListener("offline", tick);
    };
  }, []);
  if (state === "ok") return null;
  return (
    <div className="netbar" role="status">
      {state === "offline" ? "No internet" : WORDS[state]}
    </div>
  );
}
