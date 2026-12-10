"use client";
import { useEffect, useState } from "react";
import { oldPasskeys } from "@/lib/passkey";
import { isPQ } from "@/lib/pq";

/** The staging site says what it is on every screen (docs/PQ.md). Nothing on any other site. */
export function PQMark() {
  const [on, setOn] = useState(false);
  const [old, setOld] = useState(false);
  useEffect(() => (setOn(isPQ()), setOld(oldPasskeys())), []);
  return on ? (
    <div className="pqmark" role="note">
      {old ? "Staging, with the old pq.instantwallet.io passkeys." : "Staging. Post-quantum upgrade, not audited."}
    </div>
  ) : null;
}
