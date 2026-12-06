import * as React from "react";
import { flushSync } from "react-dom";
import { cn } from "@/utils/cn";
import { BUSINESS, SHOWCASE } from "./business";
import { HeroHall } from "./HeroHall";

const DWELL = 6000;
const SLIDE_MS = 900;

/**
 * The platform home page's hero: one sample floor per kind of business (a study hall, a car park, a party
 * hall), sliding past one after another. The strip runs one way only: after the last kind comes a copy of
 * the first, and once that copy has slid in the strip jumps back to the real first one, so the loop never
 * rewinds. It waits while the pointer or focus is on a card, so a visitor can try the one in front of
 * them. For a reader who asked for less motion the cards change in place, without sliding.
 */
export function HeroCarousel() {
  const slides = React.useMemo(() => [...SHOWCASE, SHOWCASE[0]], []);
  const reduced = React.useMemo(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false, []);
  const [pos, setPos] = React.useState(0);
  const [paused, setPaused] = React.useState(false);
  const [jumping, setJumping] = React.useState(false);
  const animate = !reduced && !jumping;

  const strip = React.useRef<HTMLDivElement>(null);
  const last = SHOWCASE.length;

  // Move on after the dwell, unless someone is using the card in front of them. The strip never goes past
  // the copy of the first card, whatever happens to the jump below.
  React.useEffect(() => {
    if (paused) return;
    const id = window.setTimeout(() => setPos((p) => (reduced ? (p + 1) % last : Math.min(p + 1, last))), DWELL);
    return () => window.clearTimeout(id);
  }, [paused, pos, reduced, last]);

  // Once the copy of the first card has slid in, swap it for the real one without moving: the jump is
  // committed and laid out with the transition off, then the transition comes back on, so it never plays.
  const jumpHome = React.useCallback(() => {
    const el = strip.current;
    if (!el) return;
    flushSync(() => { setJumping(true); setPos(0); });
    void el.offsetWidth;
    setJumping(false);
  }, []);
  // The end of the slide says when; a browser that never says (a tab in the background runs no transitions)
  // gets the jump from the clock instead, so the strip can never be left on the copy
  React.useEffect(() => {
    if (pos !== last) return;
    const id = window.setTimeout(jumpHome, SLIDE_MS + 150);
    return () => window.clearTimeout(id);
  }, [pos, last, jumpHome]);
  const onSlid = (e: React.TransitionEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget && pos === last) jumpHome();
  };

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Kinds of venues you can book"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setPaused(false); }}
      // the strip is clipped on its sides only; the padding leaves room for the card's shadow
      className="-mx-12 -mb-16 -mt-10 overflow-hidden"
    >
      <div
        ref={strip}
        aria-live={paused ? "polite" : "off"}
        onTransitionEnd={onSlid}
        className={cn("flex", animate && "transition-transform ease-[cubic-bezier(.65,0,.35,1)]")}
        style={{ transform: `translateX(-${pos * 100}%)`, transitionDuration: `${SLIDE_MS}ms` }}
      >
        {slides.map((s, i) => {
          const shown = i === pos;
          return (
            <div
              key={`${s.type}-${i}`}
              role="group"
              aria-roledescription="slide"
              aria-label={`${(i % SHOWCASE.length) + 1} of ${SHOWCASE.length}: ${s.label}`}
              aria-hidden={!shown}
              {...(!shown ? { inert: "" } : {})}
              className="w-full shrink-0 px-12 pb-16 pt-10"
            >
              <HeroHall business={BUSINESS[s.type]} />
            </div>
          );
        })}
      </div>
    </section>
  );
}
