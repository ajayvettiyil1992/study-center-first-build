import * as React from "react";

const reduced = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Watches the whole document for [data-reveal] / [data-reveal-stagger] elements and marks them
 * [data-revealed] once they scroll into view. Mounted once at the app root, so pages only need the
 * attribute. Without IntersectionObserver (tests, old browsers) everything is shown immediately.
 */
export function RevealObserver() {
  React.useEffect(() => {
    const SELECTOR = "[data-reveal]:not([data-revealed]),[data-reveal-stagger]:not([data-revealed])";
    const show = (el: Element) => el.setAttribute("data-revealed", "");
    if (typeof IntersectionObserver === "undefined" || reduced()) {
      const all = () => document.querySelectorAll(SELECTOR).forEach(show);
      all();
      const mo = new MutationObserver(all);
      mo.observe(document.body, { childList: true, subtree: true });
      return () => mo.disconnect();
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            show(e.target);
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
    );
    const scan = () => document.querySelectorAll(SELECTOR).forEach((el) => io.observe(el));
    scan();
    let queued = false;
    const mo = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        scan();
      });
    });
    mo.observe(document.body, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      io.disconnect();
    };
  }, []);
  return null;
}

/** Counts up from 0 to `value` once (ease-out), then follows later changes instantly. */
export function CountUp({ value, format = (n) => Math.round(n).toLocaleString("en-IN"), duration = 1100 }: {
  value: number;
  format?: (n: number) => string;
  duration?: number;
}) {
  const [shown, setShown] = React.useState(() => (reduced() ? value : 0));
  const done = React.useRef(false);
  React.useEffect(() => {
    if (done.current || !value || reduced() || typeof requestAnimationFrame === "undefined") {
      setShown(value);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / duration);
      setShown(value * (1 - Math.pow(1 - p, 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
      else done.current = true;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return <span className="tabular-nums">{format(shown)}</span>;
}
