"use client";

import { useState } from "react";
import { noExt, syncNoExt } from "@/lib/local";
import { chainById } from "@/lib/chains";

/**
 * Settings → Networks, on a copy on your own computer: the one switch (docs/MODES.md). Off, as it starts once you
 * have a node: nothing leaves this computer but calls to your own nodes ("No external traffic", lib/noext.ts), and
 * only their networks are shown. On: the other networks too, through outside servers. Flipping it reloads the page.
 */
export function NoExternal({ toast }: { toast: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  const on = noExt();
  const flip = async (v: boolean) => {
    setBusy(true);
    const err = await syncNoExt(v);
    setBusy(false);
    if (err) toast(err);
  };
  return (
    <div className="stack" style={{ gap: 6 }}>
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" checked={!on} disabled={busy} onChange={e => flip(!e.target.checked)} />
        Show networks I run no node for
      </label>
      {on ? (
        <span className="fine">Only {on.chains.map(c => chainById(c)?.name ?? c).join(", ")}. Nothing leaves this computer.</span>
      ) : (
        <span className="fine">Through outside servers.</span>
      )}
    </div>
  );
}
