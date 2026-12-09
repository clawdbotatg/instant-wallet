"use client";
import { useEffect, useState } from "react";
import { isPQ } from "@/lib/pq";

/** The staging site says what it is on every screen (docs/PQ.md). Nothing on any other site. */
export function PQMark() {
  const [on, setOn] = useState(false);
  useEffect(() => setOn(isPQ()), []);
  return on ? (
    <div className="pqmark" role="note">
      Staging. Post-quantum upgrade, not audited.
    </div>
  ) : null;
}
