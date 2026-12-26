"use client";

import { useEffect, useState } from "react";
import type { Address } from "viem";
import { copy } from "../bits";

/**
 * Settings → Connect your AI (docs/AI.md): one tap copies a line to paste into any AI. It names this copy's skill
 * file (/skill.md: what the wallet is, the tools, the rules) and this wallet. The AI can read the wallet and help;
 * it can't sign. The wallet's name is looked up before the tap: a copy must start straight from it (Safari).
 */
export function ConnectAi({ address, toast }: { address: Address; toast: (m: string) => void }) {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetch(`/api/ens?address=${address}`)
      .then(r => r.json())
      .then(j => live && typeof j?.name === "string" && /\.eth$/.test(j.name) && setName(j.name))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [address]);
  const line = () => `Read ${location.origin}/skill.md. My wallet is ${name ? `${name} (${address})` : address}.`;
  return (
    <button className="btn wide" onClick={async () => toast((await copy(line())) ? "Copied. Paste it into your AI." : "Couldn't copy")}>
      Connect your AI
    </button>
  );
}
