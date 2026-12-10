"use client";
import { useEffect } from "react";

/**
 * Two rules for every button, in one place (EXPECTATIONS #2), so no screen does them by hand:
 *
 * 1. The main green button stays on screen (Austin, 12-09: a swap's rows loaded and pushed "Sign to swap" half off
 *    the bottom). When what is above it grows and pushes it out of view, the sheet or the page scrolls to it. Only
 *    then: a button you scrolled away from, or one that was never in view, is left alone.
 * 2. A button's words are one line (Austin, 12-09: "Sign to send everything on Base" was four lines, spilling out).
 *    Too long: less padding, then smaller letters, down to 13px; still too long: two small lines, never more.
 */
const MAIN = ".btn-green:not(.btn-sm)";
const MIN_FONT = 13;

type Box = Element | Window;
const boxOf = (el: Element): Box => {
  for (let n = el.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement)
    if (/auto|scroll/.test(getComputedStyle(n).overflowY)) return n;
  return window;
};
const viewOf = (b: Box) => {
  if (b === window) return { top: 0, bottom: window.innerHeight };
  const r = (b as Element).getBoundingClientRect();
  return { top: Math.max(0, r.top), bottom: Math.min(window.innerHeight, r.bottom) };
};
const heightOf = (b: Box) => (b === window ? document.documentElement.scrollHeight : (b as Element).scrollHeight);
const shown = (el: Element) => el.getClientRects().length > 0;
const inView = (el: Element, v: { top: number; bottom: number }) => {
  const r = el.getBoundingClientRect();
  return r.top >= v.top - 1 && r.bottom <= v.bottom + 1;
};

export function ButtonWatch() {
  useEffect(() => {
    // 1. per scrolling box: was its main button in view (or, a sheet with none yet: did it all fit), how tall it was
    const seen = new Map<Box, { ok: boolean; h: number; mine: number }>();
    const mainOf = () => {
      const m = new Map<Box, Element | null>();
      document.querySelectorAll(".sheet").forEach(s => m.set(s, null));
      document.querySelectorAll(MAIN).forEach(b => shown(b) && m.set(boxOf(b), b)); // the last one in a box wins
      return m;
    };
    const keep = (grew: boolean) => {
      const now = mainOf();
      for (const b of seen.keys()) if (b !== window && !(b as Element).isConnected) seen.delete(b);
      for (const [box, btn] of now) {
        const v = viewOf(box);
        const h = heightOf(box);
        const was = seen.get(box);
        const fits = box !== window && h <= (box as Element).clientHeight + 1;
        const ok = btn ? inView(btn, v) : fits;
        if (!grew && was && Date.now() < was.mine) continue; // our own scroll is still moving
        if (grew && btn && was?.ok && !ok && h > was.h) {
          const r = btn.getBoundingClientRect();
          const by = r.bottom - v.bottom + 16;
          // never scroll the box you are typing in off the top
          const a = document.activeElement;
          const typing = a && /^(INPUT|TEXTAREA)$/.test(a.tagName) && (box === window || (box as Element).contains(a)) ? a.getBoundingClientRect().top - by < v.top : false;
          if (by > 0 && !typing) {
            (box as Window).scrollBy({ top: by, behavior: "smooth" });
            seen.set(box, { ok: true, h, mine: Date.now() + 700 });
            continue;
          }
        }
        seen.set(box, { ok, h, mine: 0 });
      }
    };

    // 2. one line; when it can't be, smaller, then two lines
    const fitted = new WeakMap<HTMLElement, string>();
    const wide = (el: HTMLElement) => {
      const cs = getComputedStyle(el);
      const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const r = document.createRange();
      r.selectNodeContents(el);
      return r.getBoundingClientRect().width > room + 0.5;
    };
    const fit = () => {
      document.querySelectorAll<HTMLElement>(".btn").forEach(el => {
        if (!shown(el)) return;
        const key = `${el.textContent}|${el.clientWidth}`;
        if (fitted.get(el) === key) return;
        el.classList.remove("btn-tight", "btn-two");
        el.style.fontSize = "";
        if (wide(el)) {
          el.classList.add("btn-tight");
          let px = Math.floor(parseFloat(getComputedStyle(el).fontSize));
          while (px > MIN_FONT && wide(el)) el.style.fontSize = `${--px}px`;
          if (wide(el)) el.classList.add("btn-two");
        }
        fitted.set(el, `${el.textContent}|${el.clientWidth}`);
      });
    };

    let raf = 0;
    const tick = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        fit();
        keep(true);
      });
    };
    const scrolled = () => keep(false);
    const mo = new MutationObserver(tick);
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    window.addEventListener("resize", tick);
    document.addEventListener("scroll", scrolled, { capture: true, passive: true });
    // a sheet slides in: its button is where it will stay only once that ends
    document.addEventListener("animationend", scrolled, true);
    document.addEventListener("transitionend", scrolled, true);
    tick();
    return () => {
      mo.disconnect();
      window.removeEventListener("resize", tick);
      document.removeEventListener("scroll", scrolled, { capture: true });
      document.removeEventListener("animationend", scrolled, true);
      document.removeEventListener("transitionend", scrolled, true);
      cancelAnimationFrame(raf);
    };
  }, []);
  return null;
}
