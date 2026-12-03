"use client";
import { useEffect, useState } from "react";
import { isPQ } from "@/lib/pq";

/** The post-quantum test site says what it is on every screen (docs/PQ.md). Nothing on any other site. */
export function PQMark() {
  const [on, setOn] = useState(false);
  useEffect(() => setOn(isPQ()), []);
  return on ? (
    <div className="pqmark" role="note">
      Post-quantum test. Not audited.
    </div>
  ) : null;
}
