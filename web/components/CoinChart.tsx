"use client";

import { useEffect, useRef, useState } from "react";
import { usd, when } from "@/lib/format";
import { type ChartRange, chartKept, chartPoints, coinKey } from "@/lib/price";
import type { Asset } from "@/lib/types";
import { Change } from "./bits";

const RANGES: [ChartRange, string][] = [["d", "1D"], ["w", "1W"], ["m", "1M"], ["y", "1Y"]];
const W = 300, H = 100; // the drawing's own units: it stretches to the sheet's width

/**
 * A coin's price as a line, over the Send and Swap forms when a coin's row was tapped (Austin 12-07): the price now,
 * how much it moved over the range (<Change>), green when up and red when down. A finger or the mouse on the line
 * reads the price at that time. 1D, 1W, 1M, 1Y. A coin with no history draws nothing.
 */
export function CoinChart({ a }: { a: Asset }) {
  const [range, setRange] = useState<ChartRange>("d");
  const k = `${coinKey(a)}:${range}`;
  const [got, setGot] = useState<{ k: string; v: [number, number][] } | null>(null);
  const [spot, setAt] = useState<number | null>(null); // the point under the finger
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let gone = false;
    setAt(null);
    // what this device kept draws at once; the server is asked only when that is old (lib/price.ts)
    const had = chartKept(a, range);
    if (had) setGot({ k, v: had.v });
    // an ask that failed is asked again every 5 seconds while this range is up: the bar keeps breathing, never a
    // blank chart (Austin 12-07: a month's line didn't come and nothing was drawn)
    const ask = () => void chartPoints(a, range).then(v => !gone && (v ? setGot({ k, v: v.length ? v : had?.v ?? [] }) : (again = setTimeout(ask, 5000))));
    let again: ReturnType<typeof setTimeout> | undefined;
    if (!had?.fresh) ask();
    return () => {
      gone = true;
      clearTimeout(again);
    };
  }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  const pts = got?.k === k ? got.v : null;
  if (pts && pts.length < 2 && range === "d") return null; // a coin nobody has a history for
  const at = spot !== null && pts?.length ? Math.min(spot, pts.length - 1) : null; // a new line can be shorter than the one under the finger
  const lo = pts?.length ? Math.min(...pts.map(p => p[1])) : 0;
  const hi = pts?.length ? Math.max(...pts.map(p => p[1])) : 1;
  const x = (i: number) => (pts!.length > 1 ? (i / (pts!.length - 1)) * W : 0);
  const y = (v: number) => (hi === lo ? H / 2 : H - 4 - ((v - lo) / (hi - lo)) * (H - 8));
  const line = pts && pts.length > 1 ? pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p[1]).toFixed(1)}`).join("") : "";
  const now = at !== null && pts ? pts[at][1] : a.price ?? pts?.[pts.length - 1]?.[1] ?? null;
  const move = pts && pts.length > 1 && now ? now / pts[0][1] - 1 : null;
  const all = pts && pts.length > 1 ? (a.price ?? pts[pts.length - 1][1]) / pts[0][1] - 1 : null; // the whole range: the line's color, whatever the finger is on
  const color = all === null || Math.abs(all) < 0.00005 ? "var(--muted)" : all > 0 ? "var(--mint-d)" : "var(--coral)";
  const point = (e: React.PointerEvent) => {
    if (!pts || pts.length < 2 || !box.current) return;
    const r = box.current.getBoundingClientRect();
    setAt(Math.max(0, Math.min(pts.length - 1, Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1)))));
  };
  return (
    <div className="coin-chart">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
        <b style={{ fontSize: 22 }}>{now === null ? "" : usd(now)}</b>
        <span className="fine">
          {at !== null && pts ? `${when(pts[at][0] * 1000)} · ` : ""}
          <Change v={move} />
        </span>
      </div>
      <div ref={box} className="coin-chart-line" onPointerDown={point} onPointerMove={point} onPointerLeave={() => setAt(null)} onPointerUp={e => e.pointerType !== "mouse" && setAt(null)} onPointerCancel={() => setAt(null)}>
        {!pts && <div className="loading-bar row" />}
        {line && (
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-label={`${a.symbol} price`} role="img">
            <path d={`${line}L${W} ${H}L0 ${H}Z`} fill={color} opacity={0.08} />
            <path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        {at !== null && pts && (
          <>
            <i className="coin-chart-at" style={{ left: `${(x(at) / W) * 100}%` }} />
            <i className="coin-chart-dot" style={{ left: `${(x(at) / W) * 100}%`, top: `${(y(pts[at][1]) / H) * 100}%`, background: color }} />
          </>
        )}
      </div>
      <div className="pair coin-chart-ranges">
        {RANGES.map(([r, label]) => (
          <button key={r} className={`pill ${r === range ? "on" : ""}`} aria-pressed={r === range} onClick={r === range ? undefined : () => setRange(r)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
